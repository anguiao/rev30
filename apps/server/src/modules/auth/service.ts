import { randomUUID } from 'node:crypto'
import {
  LOGIN_FAILURE_REASON_ACCOUNT_DISABLED,
  LOGIN_FAILURE_REASON_INVALID_CREDENTIALS,
  LOGIN_FAILURE_REASON_RATE_LIMITED,
  LOGIN_LOG_RESULT_SUCCESS,
  USER_STATUS_ENABLED,
  type AuthLoginInput,
  type AuthPasswordUpdateInput,
  type AuthProfileUpdateInput,
  type LoginFailureReason,
} from '@rev30/contracts'
import { subSeconds } from '@rev30/utils'
import type { Db } from '../../db'
import { createAttachmentAccessToken } from '../attachments/access-token'
import { toUserConflictError, toUserInvalidAvatarError } from '../system/users/errors'
import { toUser } from '../system/users/mapper'
import { createUserAccessService } from './access'
import type { AuthConfig } from './config'
import {
  AuthAccessTokenExpiredError,
  AuthInvalidAccessTokenError,
  AuthInvalidRefreshTokenError,
  AuthUnauthorizedError,
} from './errors'
import { hashPassword, verifyPassword } from './password'
import { withPasswordAttempt } from './password-attempts'
import { createAuthRepository, type AuthRequestMetadata } from './repository'
import {
  createTokenPair,
  verifyAccessToken,
  verifyAccessTokenAllowExpired,
  verifyRefreshToken,
} from './tokens'

const dummyPasswordHash =
  'scrypt$rev30-auth-dummy-salt$gqCTp4XOR3Xf1LvfHOITCoogF-vpgXvmPkOuxWGr-ChkgWkyXG0_Zf19YMXZ_Oy3mXaxJAVa2LGtlr8sJPJDjA'

async function withUserWriteConstraints<T>(operation: () => Promise<T>) {
  try {
    return await operation()
  } catch (error) {
    const uniqueConflict = toUserConflictError(error)

    if (uniqueConflict) {
      throw uniqueConflict
    }

    const invalidAvatar = toUserInvalidAvatarError(error)

    if (invalidAvatar) {
      throw invalidAvatar
    }

    throw error
  }
}

export function createAuthService(database: Db, config: AuthConfig) {
  const repository = createAuthRepository(database)
  const accessService = createUserAccessService(database)

  async function createTokens(userId: string, sessionId: string, issuedAt: Date) {
    const pair = await createTokenPair(userId, sessionId, config, issuedAt)
    const attachmentAccessToken = await createAttachmentAccessToken(
      userId,
      sessionId,
      config,
      issuedAt,
    )
    return { ...pair, attachmentAccessToken }
  }

  return {
    async login(input: AuthLoginInput, metadata: AuthRequestMetadata) {
      const recordFailure = (
        tx: Db,
        userId: string | null,
        failureReason: LoginFailureReason,
        now: Date,
      ) =>
        createAuthRepository(tx).recordFailedLogin({
          username: input.username,
          userId,
          failureReason,
          metadata,
          now,
        })

      return withPasswordAttempt(
        database,
        { operation: 'login', identifier: input.username },
        async (tx, attemptedAt) => {
          const auth = createAuthRepository(tx)
          const account = await auth.findActiveUserCredentialByUsername(input.username)
          const passwordHash = account?.credential.passwordHash ?? dummyPasswordHash
          const passwordMatches = await verifyPassword(input.password, passwordHash)

          if (!account || !passwordMatches || account.user.status !== USER_STATUS_ENABLED) {
            const reason =
              account && account.user.status !== USER_STATUS_ENABLED
                ? LOGIN_FAILURE_REASON_ACCOUNT_DISABLED
                : LOGIN_FAILURE_REASON_INVALID_CREDENTIALS
            await recordFailure(tx, account?.user.id ?? null, reason, attemptedAt)
            return undefined
          }

          const user = toUser(account.user, account.departments, account.roles)
          const access = await createUserAccessService(tx).resolveUserAccess(user.id)
          const sessionId = randomUUID()
          const sessionCreatedAt = new Date()
          const tokens = await createTokens(user.id, sessionId, sessionCreatedAt)
          const result = await auth.createLoginSession({
            id: sessionId,
            userId: user.id,
            username: input.username,
            credentialHash: account.credential.passwordHash,
            refreshTokenHash: tokens.refreshTokenHash,
            expiresAt: tokens.refreshExpiresAt,
            metadata,
            now: sessionCreatedAt,
          })

          if (result !== LOGIN_LOG_RESULT_SUCCESS) {
            await recordFailure(tx, user.id, result, new Date())
            return undefined
          }

          return {
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            attachmentAccessToken: tokens.attachmentAccessToken,
            tokenType: 'Bearer' as const,
            expiresIn: tokens.accessExpiresIn,
            user,
            mustChangePassword: account.credential.mustChangePassword,
            accessCodes: access.accessCodes,
            menus: access.menus,
          }
        },
        (tx, now) => recordFailure(tx, null, LOGIN_FAILURE_REASON_RATE_LIMITED, now),
      )
    },

    async refresh(refreshToken: string | undefined, accessToken?: string) {
      if (!refreshToken) {
        throw new AuthInvalidRefreshTokenError()
      }

      const verified = await verifyRefreshToken(refreshToken, config)

      if (accessToken) {
        try {
          const access = await verifyAccessTokenAllowExpired(accessToken, config)

          if (access.userId !== verified.userId || access.sessionId !== verified.sessionId) {
            throw new AuthInvalidRefreshTokenError()
          }
        } catch (error) {
          if (error instanceof AuthInvalidRefreshTokenError) {
            throw error
          }

          throw new AuthInvalidRefreshTokenError()
        }
      }

      const account = await repository.findActiveUserById(verified.userId)

      if (!account || account.user.status !== USER_STATUS_ENABLED) {
        throw new AuthInvalidRefreshTokenError()
      }

      const user = toUser(account.user, account.departments, account.roles)
      const access = await accessService.resolveUserAccess(user.id)
      const now = new Date()
      const tokens = await createTokens(user.id, verified.sessionId, now)
      const rotated = await repository.rotateSession({
        id: verified.sessionId,
        userId: user.id,
        oldHash: verified.refreshTokenHash,
        newHash: tokens.refreshTokenHash,
        expiresAt: tokens.refreshExpiresAt,
        now,
      })

      if (!rotated) {
        throw new AuthInvalidRefreshTokenError()
      }

      return {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        attachmentAccessToken: tokens.attachmentAccessToken,
        tokenType: 'Bearer' as const,
        expiresIn: tokens.accessExpiresIn,
        user,
        accessCodes: access.accessCodes,
        menus: access.menus,
      }
    },

    async logout(accessToken: string | undefined, refreshToken: string | undefined) {
      if (accessToken) {
        try {
          const access = await verifyAccessToken(accessToken, config)
          const revoked = await repository.revokeValidSession(
            access.sessionId,
            access.userId,
            'logout',
          )

          if (revoked) {
            return
          }
        } catch (error) {
          if (
            !(
              error instanceof AuthInvalidAccessTokenError ||
              error instanceof AuthAccessTokenExpiredError
            )
          ) {
            throw error
          }
        }
      }

      if (!refreshToken) {
        return
      }

      try {
        const refresh = await verifyRefreshToken(refreshToken, config)
        await repository.revokeValidSession(
          refresh.sessionId,
          refresh.userId,
          'logout',
          refresh.refreshTokenHash,
        )
      } catch (error) {
        if (!(error instanceof AuthInvalidRefreshTokenError)) {
          throw error
        }
      }
    },

    async me(accessToken: string | undefined) {
      if (!accessToken) {
        throw new AuthUnauthorizedError()
      }

      let verified: Awaited<ReturnType<typeof verifyAccessToken>>

      try {
        verified = await verifyAccessToken(accessToken, config)
      } catch (error) {
        if (error instanceof AuthAccessTokenExpiredError) {
          throw error
        }

        throw new AuthUnauthorizedError()
      }

      const now = new Date()
      let account = await repository.findValidSessionUser(verified.sessionId, verified.userId, now)

      if (!account) {
        throw new AuthUnauthorizedError()
      }

      if (account.session.lastActiveAt <= subSeconds(now, 300)) {
        const touched = await repository.touchSession(
          verified.sessionId,
          verified.userId,
          subSeconds(now, 300),
          now,
        )
        if (!touched) {
          account = await repository.findValidSessionUser(verified.sessionId, verified.userId, now)

          if (!account) {
            throw new AuthUnauthorizedError()
          }
        }
      }

      const user = toUser(account.user, account.departments, account.roles)
      const access = await accessService.resolveUserAccess(user.id)

      return {
        user,
        currentSessionId: verified.sessionId,
        accessCodes: access.accessCodes,
        menus: access.menus,
        isAdmin: access.isAdmin,
      }
    },

    async updateProfile(userId: string, input: AuthProfileUpdateInput) {
      const updated = await withUserWriteConstraints(() =>
        repository.updateUserProfile(userId, input),
      )

      if (!updated || updated.user.status !== USER_STATUS_ENABLED) {
        throw new AuthUnauthorizedError()
      }

      return toUser(updated.user, updated.departments, updated.roles)
    },

    async updatePassword(
      userId: string,
      currentSessionId: string,
      input: AuthPasswordUpdateInput,
      metadata: AuthRequestMetadata,
    ) {
      return withPasswordAttempt(
        database,
        { operation: 'password_change', identifier: userId },
        async (tx) => {
          const auth = createAuthRepository(tx)
          const account = await auth.findPasswordChangeAccount(userId, currentSessionId)

          if (!account || account.user.status !== USER_STATUS_ENABLED) {
            throw new AuthUnauthorizedError()
          }

          const passwordMatches = await verifyPassword(
            input.currentPassword,
            account.credential.passwordHash,
          )

          if (!passwordMatches) {
            return undefined
          }

          const user = toUser(account.user, account.departments, account.roles)
          const access = await createUserAccessService(tx).resolveUserAccess(user.id)
          const passwordHash = await hashPassword(input.newPassword)
          const now = new Date()
          const sessionId = randomUUID()
          const tokens = await createTokens(userId, sessionId, now)
          const updated = await auth.updatePasswordAndReplaceSession({
            userId,
            currentSessionId,
            credentialHash: account.credential.passwordHash,
            passwordHash,
            newSession: {
              id: sessionId,
              userId,
              refreshTokenHash: tokens.refreshTokenHash,
              expiresAt: tokens.refreshExpiresAt,
              metadata,
              now,
            },
          })

          if (!updated) {
            throw new AuthUnauthorizedError()
          }

          return {
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            attachmentAccessToken: tokens.attachmentAccessToken,
            tokenType: 'Bearer' as const,
            expiresIn: tokens.accessExpiresIn,
            user,
            accessCodes: access.accessCodes,
            menus: access.menus,
          }
        },
      )
    },
  }
}

import { z } from 'zod'
import { passwordInputSchema, usernameInputSchema } from './common'
import {
  contactInputSchema,
  resourceTreeNodeSchema,
  userAvatarIdSchema,
  userNicknameSchema,
  userSchema,
} from './system'

export const AUTH_ACTION_HEADER = 'Auth-Action'
export const AUTH_ACTION_REFRESH = 'refresh'

export const authLoginSchema = z
  .object({
    username: usernameInputSchema,
    password: z.string().refine((value) => value.trim().length > 0, '请输入密码'),
  })
  .strict()

export const authSessionResponseSchema = z.object({
  user: userSchema,
  isAdmin: z.boolean(),
  accessCodes: z.array(z.string().trim().min(1)),
  menus: z.array(resourceTreeNodeSchema),
})

export const authTokenResponseSchema = authSessionResponseSchema.extend({
  accessToken: z.string().min(1),
  tokenType: z.literal('Bearer'),
  expiresIn: z.number().int().positive(),
})

export const authLoginResponseSchema = authTokenResponseSchema.extend({
  mustChangePassword: z.boolean(),
})

export const authProfileUpdateSchema = z
  .object({
    nickname: userNicknameSchema,
    avatarId: userAvatarIdSchema.nullable().optional(),
    email: contactInputSchema,
    phone: contactInputSchema,
  })
  .strict()

export const authPasswordUpdateSchema = z
  .object({
    currentPassword: passwordInputSchema,
    newPassword: passwordInputSchema,
  })
  .strict()

export type AuthLoginInput = z.infer<typeof authLoginSchema>
export type AuthLoginResponse = z.infer<typeof authLoginResponseSchema>
export type AuthSessionResponse = z.infer<typeof authSessionResponseSchema>
export type AuthTokenResponse = z.infer<typeof authTokenResponseSchema>
export type AuthProfileUpdateInput = z.infer<typeof authProfileUpdateSchema>
export type AuthPasswordUpdateInput = z.infer<typeof authPasswordUpdateSchema>

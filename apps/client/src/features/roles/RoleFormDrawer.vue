<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useMutation, useQuery, useQueryCache } from '@pinia/colada'
import { useForm } from '@tanstack/vue-form'
import { omit, pick } from 'lodash-es'
import {
  NAlert,
  NButton,
  NDrawer,
  NDrawerContent,
  NForm,
  NSpin,
  NFormItem,
  NInput,
  NInputNumber,
  NSelect,
  NTree,
} from 'naive-ui'
import {
  RESOURCE_STATUS_ENABLED,
  ROLE_STATUS_ENABLED,
  roleCreateSchema,
  createRoleResourceIdsSchema,
  roleUpdateSchema,
  type RoleFormInput,
  roleFormSchema,
} from '@rev30/contracts'
import { normalizeTreeCheckedKeys, treeToArray } from '@rev30/utils'
import { createRole, getRole, updateRole } from './requests'
import { getResourceTreeOptions } from '../resources/requests'
import { statusSelectOptions } from '../../utils/status'
import { useDrawerUnsavedChangesGuard } from '../../composables/useDrawerUnsavedChangesGuard'
import { getErrorMessage } from '../../utils/error'
import { formItemValidationProps, setServerFieldError } from '../../utils/form'
import { ApiRequestError } from '../../utils/request'
import { toTreeOptions } from '../../utils/ui'

const props = defineProps<{
  roleId: string | null
}>()

const show = defineModel<boolean>('show', { required: true })

const emit = defineEmits<{
  saved: []
}>()

const drawerTitle = computed(() => (props.roleId === null ? '新增系统角色' : '编辑系统角色'))

const defaultFormValues: RoleFormInput = {
  name: '',
  code: '',
  status: ROLE_STATUS_ENABLED,
  sortOrder: 0,
  resourceIds: [],
}

const queryCache = useQueryCache()
const drawerSessionId = ref(0)

const {
  data: formData,
  error: formLoadError,
  isLoading,
} = useQuery({
  key: () => ['system', 'role-form', props.roleId ?? 'create'],
  enabled: () => show.value,
  async query() {
    const roleId = props.roleId
    if (roleId === null) {
      const resources = await getResourceTreeOptions()

      return {
        resources,
        formValues: defaultFormValues,
      }
    }

    const role = await getRole(roleId)
    const resources = await getResourceTreeOptions(role.resources.map((resource) => resource.id))

    return {
      resources,
      formValues: {
        ...pick(role, ['name', 'code', 'status', 'sortOrder']),
        resourceIds: role.resources.map((resource) => resource.id),
      },
    }
  },
})
const resourceTreeOptions = computed(() =>
  toTreeOptions(formData.value?.resources ?? [], {
    label: (resource) => `${resource.name} (${resource.code})`,
    disabled: (resource) => resource.status !== RESOURCE_STATUS_ENABLED,
  }),
)
const loadError = computed(() =>
  isLoading.value || formLoadError.value === null
    ? null
    : getErrorMessage(formLoadError.value, '加载系统角色信息失败'),
)

const formError = ref<string | null>(null)

const form = useForm({
  defaultValues: defaultFormValues,
  validators: {
    onChange: roleFormSchema,
    onSubmit: roleFormSchema,
  },
  onSubmit({ value }) {
    const roleId = props.roleId
    const initialResourceIds = new Set(form.options.defaultValues?.resourceIds)
    const resourcesChanged =
      value.resourceIds.length !== initialResourceIds.size ||
      value.resourceIds.some((id) => !initialResourceIds.has(id))

    formError.value = null

    saveRoleMutation.mutate({ roleId, value, resourcesChanged })
  },
})

const { isLoading: isSaving, ...saveRoleMutation } = useMutation({
  onMutate() {
    return {
      sessionId: drawerSessionId.value,
    }
  },
  mutation: ({
    roleId,
    value,
    resourcesChanged,
  }: {
    roleId: string | null
    value: RoleFormInput
    resourcesChanged: boolean
  }) => {
    if (roleId === null) {
      return createRole(roleCreateSchema.parse(value))
    }

    const input = resourcesChanged ? value : omit(value, 'resourceIds')
    return updateRole(roleId, roleUpdateSchema.parse(input))
  },
  onSuccess(_, { roleId }, { sessionId }) {
    if (!show.value || props.roleId !== roleId || sessionId !== drawerSessionId.value) {
      return
    }

    if (roleId !== null) {
      void queryCache.invalidateQueries({
        key: ['system', 'role-form', roleId],
        exact: true,
      })
    }

    emit('saved')
    show.value = false
  },
  onError(error, { roleId }, { sessionId }) {
    if (!show.value || props.roleId !== roleId || sessionId !== drawerSessionId.value) {
      return
    }

    if (error instanceof ApiRequestError && setServerFieldError(form, error.field, error.message)) {
      return
    }

    formError.value = getErrorMessage(error, '保存系统角色失败')
  },
})

function handleSubmit() {
  if (isLoading.value || isSaving.value || loadError.value) {
    return
  }

  void form.handleSubmit()
}

watch(
  () => [show.value, props.roleId] as const,
  ([isVisible]) => {
    if (!isVisible) {
      return
    }

    drawerSessionId.value += 1
    saveRoleMutation.reset()
    formError.value = null
    form.reset(defaultFormValues)
  },
  {
    immediate: true,
  },
)

watch(
  () => [show.value, formData.value?.formValues] as const,
  ([isVisible, formValues]) => {
    if (!isVisible || formValues === undefined) {
      return
    }

    if (form.state.isDirty || !form.state.isDefaultValue) {
      return
    }

    form.reset(formValues)
  },
  {
    immediate: true,
  },
)

const resourceIdsSchema = computed(() =>
  createRoleResourceIdsSchema(treeToArray(formData.value?.resources ?? [])),
)

const isFormDirty = form.useSelector((state) => !state.isDefaultValue)
const { requestClose, handleDrawerShowUpdate } = useDrawerUnsavedChangesGuard({
  show,
  isDirty: isFormDirty,
  isSaving,
})
</script>

<template>
  <NDrawer
    :show="show"
    placement="right"
    :width="640"
    :mask-closable="false"
    :close-on-esc="false"
    @update:show="handleDrawerShowUpdate"
  >
    <NDrawerContent :title="drawerTitle" :closable="!isSaving">
      <div class="flex flex-col gap-4">
        <NAlert v-if="loadError" type="error" :show-icon="false">
          {{ loadError }}
        </NAlert>

        <NAlert v-if="formError" type="error" :show-icon="false">
          {{ formError }}
        </NAlert>

        <NSpin v-if="isLoading && formData === undefined" />

        <NForm v-if="formData !== undefined" @submit.prevent="handleSubmit">
          <form.Field name="name" v-slot="{ field, state }">
            <NFormItem label="名称" v-bind="formItemValidationProps(state.meta)">
              <NInput
                data-test="role-form-name"
                :value="state.value"
                placeholder="请输入名称"
                @blur="field.handleBlur"
                @update:value="field.handleChange"
              />
            </NFormItem>
          </form.Field>

          <form.Field name="code" v-slot="{ field, state }">
            <NFormItem label="编码" v-bind="formItemValidationProps(state.meta)">
              <NInput
                data-test="role-form-code"
                :value="state.value"
                placeholder="请输入编码"
                @blur="field.handleBlur"
                @update:value="field.handleChange"
              />
            </NFormItem>
          </form.Field>

          <form.Field name="status" v-slot="{ field, state }">
            <NFormItem label="状态" v-bind="formItemValidationProps(state.meta)">
              <NSelect
                :value="state.value"
                :options="statusSelectOptions"
                @update:value="field.handleChange"
              />
            </NFormItem>
          </form.Field>

          <form.Field name="sortOrder" v-slot="{ field, state }">
            <NFormItem label="排序" v-bind="formItemValidationProps(state.meta)">
              <NInputNumber
                class="w-full"
                :value="state.value"
                :precision="0"
                :show-button="false"
                placeholder="请输入排序"
                @blur="field.handleBlur"
                @update:value="field.handleChange($event ?? 0)"
              />
            </NFormItem>
          </form.Field>

          <form.Field
            v-if="formData !== undefined"
            name="resourceIds"
            :validators="{ onChange: resourceIdsSchema }"
            v-slot="{ field, state }"
          >
            <NFormItem label="权限资源" v-bind="formItemValidationProps(state.meta)">
              <NTree
                data-test="role-form-resources"
                block-line
                checkable
                :cascade="false"
                :data="resourceTreeOptions"
                :checked-keys="state.value"
                @update:checked-keys="
                  (keys) => {
                    field.handleChange(
                      normalizeTreeCheckedKeys(formData?.resources ?? [], keys, state.value),
                    )
                  }
                "
              />
            </NFormItem>
          </form.Field>
        </NForm>
      </div>

      <template #footer>
        <div class="flex justify-end gap-3">
          <NButton :disabled="isSaving" @click="requestClose">取消</NButton>
          <NButton
            data-test="role-form-submit"
            type="primary"
            :disabled="isLoading || isSaving || !!loadError"
            :loading="isSaving"
            @click="handleSubmit"
          >
            保存
          </NButton>
        </div>
      </template>
    </NDrawerContent>
  </NDrawer>
</template>

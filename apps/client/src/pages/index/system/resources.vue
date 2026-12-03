<script setup lang="ts">
import type { ResourceStatus } from '@rev30/contracts'
import { computed, h, ref, watch } from 'vue'
import { useQuery, useQueryCache } from '@pinia/colada'
import type {
  ButtonProps,
  DataTableColumn,
  DataTableColumns,
  DataTableRowKey,
  SelectOption,
} from 'naive-ui'
import {
  NAlert,
  NButton,
  NDataTable,
  NForm,
  NFormItemGi,
  NGrid,
  NGridItem,
  NInput,
  NSelect,
  NTag,
  useDialog,
  useMessage,
} from 'naive-ui'
import {
  RESOURCE_TYPE_ACTION,
  RESOURCE_TYPE_DIRECTORY,
  RESOURCE_TYPE_EXTERNAL,
  RESOURCE_TYPE_MENU,
  type ResourceTreeNode,
  type ResourceType,
} from '@rev30/contracts'
import {
  filterTree,
  formatDisplayDateTime,
  getTreeNodeCount,
  isLeafInTree,
  treeToArray,
} from '@rev30/utils'
import { useAdminPageTitle } from '../../../composables/useAdminPageTitle'
import { useDrawer } from '../../../composables/useDrawer'
import { useAuthStore } from '../../../stores/auth'
import { getErrorMessage } from '../../../utils/error'
import {
  STATUS_FILTER_ALL,
  statusFilterOptions,
  statusLabels,
  statusTagTypes,
  type StatusFilter,
} from '../../../utils/status'
import { deleteResource, getResourceTree } from '../../../features/resources/requests'
import { resourceTypeLabels } from '../../../features/resources/labels'
import { renderTableActionButton, renderTableActions } from '../../../utils/ui'

const pageTitle = useAdminPageTitle('权限资源')

const auth = useAuthStore()
const message = useMessage()
const dialog = useDialog()
const queryCache = useQueryCache()

type ResourceTypeFilter = ResourceType | 'all'

type ResourceFilters = {
  keyword: string
  type: ResourceTypeFilter
  status: StatusFilter
}
type ResourceActiveFilters = {
  keyword: string
  type: ResourceType | null
  status: ResourceStatus | null
}

const filters = ref<ResourceFilters>({
  keyword: '',
  type: 'all',
  status: STATUS_FILTER_ALL,
})
const activeFilters = ref<ResourceActiveFilters>({
  keyword: '',
  type: null,
  status: null,
})
const emptyResourceTree: ResourceTreeNode[] = []

const {
  data: resourceTree,
  error: resourceTreeError,
  isLoading,
} = useQuery({
  key: () => ['system', 'resources', 'tree'],
  placeholderData: () => emptyResourceTree,
  query: () => getResourceTree(),
})

function handleSearch() {
  activeFilters.value = {
    keyword: filters.value.keyword.trim(),
    type: filters.value.type === 'all' ? null : filters.value.type,
    status: filters.value.status === STATUS_FILTER_ALL ? null : filters.value.status,
  }
}

function handleReset() {
  filters.value = {
    keyword: '',
    type: 'all',
    status: STATUS_FILTER_ALL,
  }
  activeFilters.value = {
    keyword: '',
    type: null,
    status: null,
  }
}

const rawTree = computed(() => resourceTree.value ?? emptyResourceTree)
const loadErrorMessage = computed(() =>
  resourceTreeError.value === null
    ? ''
    : getErrorMessage(resourceTreeError.value, '加载权限资源失败'),
)

const rows = computed(() => {
  const normalizedKeyword = activeFilters.value.keyword.trim().toLowerCase()
  const hasKeyword = normalizedKeyword.length > 0
  const selectedType = activeFilters.value.type
  const selectedStatus = activeFilters.value.status

  return filterTree(rawTree.value, {
    matches: (node) => {
      const matchesKeyword =
        !hasKeyword ||
        node.name.toLowerCase().includes(normalizedKeyword) ||
        node.code.toLowerCase().includes(normalizedKeyword) ||
        node.path?.toLowerCase().includes(normalizedKeyword) === true ||
        node.externalUrl?.toLowerCase().includes(normalizedKeyword) === true
      const matchesType = selectedType === null || node.type === selectedType
      const matchesStatus = selectedStatus === null || node.status === selectedStatus

      return matchesKeyword && matchesType && matchesStatus
    },
  })
})

const visibleCount = computed(() => getTreeNodeCount(rows.value))

const {
  component: ResourceFormDrawer,
  hasOpened: hasOpenedResourceDrawer,
  visible: isResourceDrawerVisible,
  open: showResourceDrawer,
} = useDrawer(() => import('../../../features/resources/ResourceFormDrawer.vue'))
const editingResourceId = ref<string | null>(null)
const selectedParentResourceId = ref<string | null>(null)
function openResourceFormDrawer(resourceId: string | null = null, parentId: string | null = null) {
  editingResourceId.value = resourceId
  selectedParentResourceId.value = parentId
  showResourceDrawer()
}
async function invalidateResourceTreeQuery() {
  await queryCache.invalidateQueries({
    key: ['system', 'resources', 'tree'],
    exact: true,
  })
}
async function handleResourceSaved() {
  message.success('保存权限资源成功')
  await invalidateResourceTreeQuery()
}

function confirmDeleteResource(resource: ResourceTreeNode) {
  if (!isLeafInTree(rawTree.value, resource.id)) {
    return
  }

  const positiveButtonProps: ButtonProps & Record<string, unknown> = {
    type: 'error',
    'data-test': 'resources-delete-confirm',
  }

  dialog.warning({
    title: '确认删除',
    content: `确定删除权限资源“${resource.name}”吗？`,
    positiveText: '删除',
    negativeText: '取消',
    positiveButtonProps,
    async onPositiveClick() {
      try {
        await deleteResource(resource.id)

        message.success('删除权限资源成功')
        await invalidateResourceTreeQuery()
      } catch (error) {
        message.error(getErrorMessage(error, '删除权限资源失败'))
        return false
      }
    },
  })
}

const expandedRowKeys = ref<DataTableRowKey[]>([])
const hasInitializedExpandedRows = ref(false)
watch(
  rawTree,
  (nextTree) => {
    const availableKeys = new Set(treeToArray(nextTree).map((node) => node.id))

    if (!hasInitializedExpandedRows.value) {
      expandedRowKeys.value = [...availableKeys]
      hasInitializedExpandedRows.value = true
      return
    }

    expandedRowKeys.value = expandedRowKeys.value.filter((key) => availableKeys.has(String(key)))
  },
  { immediate: rawTree.value.length > 0 },
)
function handleUpdateExpandedRowKeys(keys: DataTableRowKey[]) {
  expandedRowKeys.value = keys
}

function renderPathValue(resource: ResourceTreeNode) {
  return resource.path ?? resource.externalUrl ?? '-'
}

function canCreateChildResource(resource: ResourceTreeNode) {
  return resource.type === RESOURCE_TYPE_DIRECTORY || resource.type === RESOURCE_TYPE_MENU
}

const typeOptions: SelectOption[] = [
  { label: '全部', value: 'all' },
  { label: resourceTypeLabels[RESOURCE_TYPE_DIRECTORY], value: RESOURCE_TYPE_DIRECTORY },
  { label: resourceTypeLabels[RESOURCE_TYPE_MENU], value: RESOURCE_TYPE_MENU },
  { label: resourceTypeLabels[RESOURCE_TYPE_EXTERNAL], value: RESOURCE_TYPE_EXTERNAL },
  { label: resourceTypeLabels[RESOURCE_TYPE_ACTION], value: RESOURCE_TYPE_ACTION },
]

const resourceColumns: DataTableColumns<ResourceTreeNode> = [
  {
    title: '名称',
    key: 'name',
    minWidth: 220,
  },
  {
    title: '权限编码',
    key: 'code',
    minWidth: 180,
  },
  {
    title: '类型',
    key: 'type',
    width: 100,
    render: (resource) => resourceTypeLabels[resource.type],
  },
  {
    title: '路径/外链',
    key: 'pathOrExternalUrl',
    minWidth: 220,
    render: (resource) => renderPathValue(resource),
  },
  {
    title: '隐藏',
    key: 'hidden',
    width: 90,
    render: (resource) => (resource.hidden ? '是' : '否'),
  },
  {
    title: '状态',
    key: 'status',
    width: 100,
    render: (resource) =>
      h(
        NTag,
        {
          type: statusTagTypes[resource.status],
          bordered: false,
        },
        () => statusLabels[resource.status],
      ),
  },
  {
    title: '排序',
    key: 'sortOrder',
    width: 100,
  },
  {
    title: '创建时间',
    key: 'createdAt',
    minWidth: 180,
    render: (resource) => formatDisplayDateTime(resource.createdAt),
  },
]

const actionsColumn: DataTableColumn<ResourceTreeNode> = {
  title: '操作',
  key: 'actions',
  width: 180,
  fixed: 'right',
  render: (resource) =>
    renderTableActions([
      canCreateChildResource(resource)
        ? renderTableActionButton({
            label: '新增下级',
            dataTest: 'resources-create-child',
            onClick: () => openResourceFormDrawer(null, resource.id),
          })
        : null,
      renderTableActionButton({
        label: '编辑',
        dataTest: 'resources-edit',
        onClick: () => openResourceFormDrawer(resource.id),
      }),
      renderTableActionButton({
        label: '删除',
        type: 'error',
        dataTest: 'resources-delete',
        disabled: !isLeafInTree(rawTree.value, resource.id),
        onClick: () => confirmDeleteResource(resource),
      }),
    ]),
}

const columns = computed(() =>
  auth.isAdmin ? [...resourceColumns, actionsColumn] : resourceColumns,
)
</script>

<template>
  <main class="space-y-5">
    <header class="flex items-start justify-between gap-4">
      <div>
        <h1 class="text-xl font-semibold">{{ pageTitle }}</h1>
        <p class="mt-1 text-sm text-stone-500 dark:text-zinc-400">共 {{ visibleCount }} 个</p>
      </div>
      <NButton
        v-if="auth.isAdmin"
        data-test="resources-create"
        type="primary"
        @click="openResourceFormDrawer()"
      >
        新增权限资源
      </NButton>
    </header>

    <section
      class="rounded-ui border border-stone-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900"
    >
      <NForm label-placement="left" :show-feedback="false">
        <NGrid cols="1 640:12 1024:24" item-responsive :x-gap="16" :y-gap="12">
          <NFormItemGi label="关键词" span="1 640:5 1024:6" class="min-w-0">
            <NInput
              v-model:value="filters.keyword"
              data-test="resources-keyword"
              clearable
              placeholder="请输入关键词"
              class="w-full!"
            />
          </NFormItemGi>
          <NFormItemGi label="类型" span="1 640:3 1024:4" class="min-w-0">
            <NSelect
              v-model:value="filters.type"
              data-test="resources-type"
              :options="typeOptions"
              placeholder="全部"
              class="w-full!"
            />
          </NFormItemGi>
          <NFormItemGi label="状态" span="1 640:2 1024:3" class="min-w-0">
            <NSelect
              v-model:value="filters.status"
              :options="statusFilterOptions"
              placeholder="全部"
              class="w-full!"
            />
          </NFormItemGi>
          <NGridItem suffix span="1 640:2 1024:11">
            <div class="flex h-full items-center justify-end gap-2">
              <NButton data-test="resources-search" type="primary" @click="handleSearch"
                >查询</NButton
              >
              <NButton @click="handleReset">重置</NButton>
            </div>
          </NGridItem>
        </NGrid>
      </NForm>
    </section>

    <NAlert v-if="loadErrorMessage" type="error">{{ loadErrorMessage }}</NAlert>

    <section>
      <NDataTable
        :columns="columns"
        :data="rows"
        :loading="isLoading"
        :pagination="false"
        :expanded-row-keys="expandedRowKeys"
        @update:expanded-row-keys="handleUpdateExpandedRowKeys"
        :row-key="(resource: ResourceTreeNode) => resource.id"
      />
    </section>

    <ResourceFormDrawer
      v-if="auth.isAdmin && hasOpenedResourceDrawer"
      v-model:show="isResourceDrawerVisible"
      :resource-id="editingResourceId"
      :parent-id="selectedParentResourceId"
      @saved="handleResourceSaved"
    />
  </main>
</template>

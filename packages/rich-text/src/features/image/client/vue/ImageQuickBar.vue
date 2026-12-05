<script setup lang="ts">
import type { RichTextQuickBarComponentProps } from '../../../../client/vue/quick-bar'
import { NButton } from 'naive-ui'
import { computed } from 'vue'
import { getSelectedImageAttrs, openImagePicker } from '../editor'

const props = defineProps<RichTextQuickBarComponentProps>()

const editor = props.editor
const downloadUrl = computed(() => {
  const src = getSelectedImageAttrs(editor.state.selection)?.src.trim()
  if (!src) return null
  if (/^data:image\/(?:jpeg|png|webp);base64,/i.test(src)) return src

  const url = URL.parse(src, document.baseURI)
  return url?.origin === window.location.origin && url.origin !== 'null' ? url.href : null
})

function openPicker() {
  openImagePicker(editor)
}
</script>

<template>
  <div class="contents">
    <NButton
      v-if="downloadUrl"
      tag="a"
      data-test="rich-text-quick-bar-image-download"
      data-rich-text-toolbar-item="image-download"
      :href="downloadUrl"
      download
      size="small"
      style="--n-padding: 0 6px"
      quaternary
      title="下载图片"
      aria-label="下载图片"
    >
      <span class="i-[lucide--download]" aria-hidden="true" />
    </NButton>
    <NButton
      data-test="rich-text-quick-bar-image"
      data-rich-text-toolbar-item="image-edit"
      size="small"
      style="--n-padding: 0 6px"
      quaternary
      title="编辑图片"
      aria-label="编辑图片"
      @click="openPicker"
    >
      <span class="i-[lucide--pencil]" aria-hidden="true" />
    </NButton>
  </div>
</template>

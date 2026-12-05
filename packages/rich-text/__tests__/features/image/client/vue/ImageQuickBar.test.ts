import { flushPromises, mount } from '@vue/test-utils'
import { markRaw } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { collectRichTextEditorExtensions } from '../../../../../src/client/editor/feature'
import { imageQuickBar } from '../../../../../src/features/image/client/vue'
import { appendTestElement, createTestEditor } from '../../../../helpers/editor'
import { createImageTestEditorPreset } from '../../../../helpers/image-editor'

describe('ImageQuickBar', () => {
  it('offers native downloads for local images and keeps external images editable', async () => {
    const localSrc = new URL('/uploads/image.png', document.baseURI).href
    const embeddedSrc = 'data:image/png;base64,aGVsbG8='
    const externalSrc = '//images.example.invalid/cover.png'
    const preset = createImageTestEditorPreset({ upload: async () => ({ src: localSrc }) })
    const editor = createTestEditor({
      extensions: collectRichTextEditorExtensions(preset),
      content: {
        type: 'doc',
        content: [localSrc, embeddedSrc, externalSrc].map((src) => ({
          type: 'image',
          attrs: { src },
        })),
      },
    })
    editor.commands.setNodeSelection(0)

    const wrapper = mount(imageQuickBar.component, {
      attachTo: appendTestElement('div'),
      props: {
        ...imageQuickBar.props,
        editor: markRaw(editor),
      },
    })
    const controls = wrapper.findAll('[data-rich-text-toolbar-item]')
    const download = controls[0]!

    expect(controls.map((control) => control.attributes('aria-label'))).toEqual([
      '下载图片',
      '编辑图片',
    ])
    expect(download.element.tagName).toBe('A')
    expect(download.attributes('href')).toBe(localSrc)
    expect(download.attributes()).toHaveProperty('download')

    editor.commands.setNodeSelection(1)
    await vi.waitFor(() => expect(wrapper.get('a').attributes('href')).toBe(embeddedSrc))

    editor.commands.setNodeSelection(2)
    await vi.waitFor(() => expect(wrapper.find('a').exists()).toBe(false))
    await wrapper.get('button[aria-label="编辑图片"]').trigger('click')
    await flushPromises()

    expect(
      document.querySelector('[data-test="rich-text-image-preview"] img')?.getAttribute('src'),
    ).toBe(externalSrc)
  })
})

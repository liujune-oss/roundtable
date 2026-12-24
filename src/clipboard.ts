export async function copyText(text: string) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text)
  // HTTP LAN pages do not expose the asynchronous Clipboard API.
  const field = document.createElement('textarea')
  const focused = document.activeElement
  field.value = text
  field.style.cssText = 'position:fixed;opacity:0;pointer-events:none'
  const container = document.querySelector('dialog[open]') ?? document.body
  container.append(field)
  try {
    field.select()
    if (!document.execCommand('copy')) throw Error('复制失败')
  } finally {
    field.remove()
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true })
  }
}

// Only an explicit import should move the host away from a valid selection.
export function roomUpdate(data: string, current: string, occupied: boolean) {
  const id = data.match(/^imported:([0-9a-f-]{36})$/)?.[1]
  if (!id || id === current) return { action: 'refresh' } as const
  return { action: occupied ? 'offer' : 'select', id } as const
}

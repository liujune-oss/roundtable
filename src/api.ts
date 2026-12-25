export async function api<T>(url: string, body?: object): Promise<T> {
  const response = await fetch(
    '/api/' + url,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      : { signal: AbortSignal.timeout(20_000) },
  )
  if (response.status === 401) location.reload()
  const data = await response.json()
  if (!response.ok) throw Error(data.error)
  return data
}

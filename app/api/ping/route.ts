export const dynamic = 'force-dynamic'
export const revalidate = 0

const headers = {
  'Cache-Control': 'no-store, max-age=0',
  Pragma: 'no-cache',
  Expires: '0',
}

export function GET(): Response {
  return new Response('ok\n', {
    status: 200,
    headers: {
      ...headers,
      'Content-Type': 'text/plain; charset=utf-8',
    },
  })
}

export function HEAD(): Response {
  return new Response(null, { status: 200, headers })
}

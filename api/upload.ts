import type { VercelRequest, VercelResponse } from '@vercel/node'
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client'

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic'])
const MAX_FILE_SIZE = 4 * 1024 * 1024

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return res.status(503).json({ error: 'Image storage is not configured yet.' })
  }
  try {
    const body = (typeof req.body === 'string' ? JSON.parse(req.body) : req.body) as HandleUploadBody
    if (!body || typeof body !== 'object') return res.status(400).json({ error: 'Invalid upload request.' })
    const event = body as unknown as {
      type?: string
      payload?: { pathname?: string; clientPayload?: string | null; blob?: { pathname?: string } }
    }
    if (event.type === 'blob.generate-client-token') {
      if (!event.payload || typeof event.payload.pathname !== 'string' || !event.payload.pathname.startsWith('orders/')) {
        return res.status(400).json({ error: 'Invalid image path.' })
      }
      if (!event.payload.clientPayload) return res.status(400).json({ error: 'Missing image content type.' })
      const clientPayload = JSON.parse(event.payload.clientPayload) as { contentType?: string }
      if (!clientPayload.contentType || !IMAGE_TYPES.has(clientPayload.contentType)) {
        return res.status(400).json({ error: 'Only JPG, PNG, WebP and HEIC images are allowed.' })
      }
    } else if (event.type === 'blob.upload-completed') {
      if (!event.payload?.blob?.pathname?.startsWith('orders/')) {
        return res.status(400).json({ error: 'Invalid image path.' })
      }
    } else {
      return res.status(400).json({ error: 'Invalid upload request.' })
    }
    const jsonResponse = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async (_pathname, clientPayload) => {
        if (!clientPayload) throw new Error('Missing image content type.')
        const payload = JSON.parse(clientPayload) as { contentType?: string }
        if (!payload.contentType || !IMAGE_TYPES.has(payload.contentType)) {
          throw new Error('Only JPG, PNG, WebP and HEIC images are allowed.')
        }
        return {
          allowedContentTypes: [payload.contentType],
          maximumSizeInBytes: MAX_FILE_SIZE,
          addRandomSuffix: true,
          allowOverwrite: false,
        }
      },
      onUploadCompleted: async () => {},
    })
    return res.status(200).json(jsonResponse)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Upload failed.'
    console.error('Vercel Blob token/upload callback failed:', message)
    const status = !process.env.BLOB_READ_WRITE_TOKEN ? 503 : 400
    return res.status(status).json({ error: message })
  }
}

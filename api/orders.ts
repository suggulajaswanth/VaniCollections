import { timingSafeEqual } from 'node:crypto'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { neon } from '@neondatabase/serverless'
import { head } from '@vercel/blob'

const MAX_FIELD_LENGTH = 1000
const IMAGE_DOMAINS = ['.public.blob.vercel-storage.com', '.blob.vercel-storage.com']

function jsonError(res: VercelResponse, status: number, error: string) {
  return res.status(status).json({ error })
}

function validBlobUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && IMAGE_DOMAINS.some(domain => url.hostname.endsWith(domain))
  } catch { return false }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!process.env.DATABASE_URL) return jsonError(res, 503, 'Database is not configured yet.')
  if (req.method === 'POST') {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) as Record<string, unknown> : req.body as Record<string, unknown>
    if (!body || typeof body !== 'object') return jsonError(res, 400, 'Invalid order details.')
    const fields = ['receiver_name', 'receiver_city', 'receiver_pin', 'receiver_address', 'receiver_mobile', 'receiver_state'] as const
    const values = fields.map(field => body[field])
    if (values.some(value => typeof value !== 'string' || !value.trim() || value.length > MAX_FIELD_LENGTH)) {
      return jsonError(res, 400, 'Please complete all delivery details.')
    }
    const [name, city, pin, address, mobile, state] = values as string[]
    if (!/^\d{6}$/.test(pin.trim())) return jsonError(res, 400, 'Enter a valid 6-digit PIN code.')
    if (!/^[0-9+()\s-]{8,16}$/.test(mobile.trim())) return jsonError(res, 400, 'Enter a valid mobile number.')
    const sareePhotos = body.sareePhotos
    if (!Array.isArray(sareePhotos) || sareePhotos.length < 1 || sareePhotos.length > 8 || !sareePhotos.every(validBlobUrl)) {
      return jsonError(res, 400, 'Add between 1 and 8 valid saree photos.')
    }
    if (!validBlobUrl(body.paymentScreenshot)) return jsonError(res, 400, 'Upload a valid payment confirmation screenshot.')
    const imageUrls = [...sareePhotos, body.paymentScreenshot]
    if (!process.env.BLOB_READ_WRITE_TOKEN) return jsonError(res, 503, 'Image storage is not configured yet.')
    try {
      const uploadedImages = await Promise.all(imageUrls.map(url => head(url)))
      if (uploadedImages.some(image => !image.pathname.startsWith('orders/'))) {
        return jsonError(res, 400, 'The uploaded images are invalid.')
      }
    } catch {
      return jsonError(res, 400, 'One or more uploaded images could not be verified.')
    }
    const sql = neon(process.env.DATABASE_URL)
    const [order] = await sql`
      INSERT INTO orders (receiver_name, receiver_city, receiver_pin, receiver_address, receiver_mobile, receiver_state, saree_photos, payment_screenshot)
      VALUES (${name.trim()}, ${city.trim()}, ${pin.trim()}, ${address.trim()}, ${mobile.trim()}, ${state.trim()}, ${JSON.stringify(sareePhotos)}, ${body.paymentScreenshot})
      RETURNING id, receiver_name, receiver_city, receiver_pin, receiver_address, receiver_mobile, receiver_state, saree_photos, payment_screenshot, status, created_at
    `
    return res.status(201).json({ order })
  }
  if (req.method === 'GET' || req.method === 'PATCH') {
    const adminPassword = process.env.ADMIN_PASSWORD
    if (!adminPassword) return jsonError(res, 503, 'Admin is not configured yet.')
    const authorization = req.headers.authorization
    const suppliedPassword = authorization?.startsWith('Bearer ') ? authorization.slice(7) : ''
    const supplied = Buffer.from(suppliedPassword)
    const expected = Buffer.from(adminPassword)
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      return jsonError(res, 401, 'Incorrect admin password.')
    }
    const sql = neon(process.env.DATABASE_URL)
    if (req.method === 'PATCH') {
      const body = (typeof req.body === 'string' ? JSON.parse(req.body) : req.body) as {
        id?: unknown
        status?: unknown
        trackingId?: unknown
        packageWeight?: unknown
      }
      if (!body || !Number.isSafeInteger(Number(body.id)) || Number(body.id) < 1) return jsonError(res, 400, 'A valid order ID is required.')
      if (body.status !== undefined) {
        if (body.status !== 'approved' && body.status !== 'rejected') return jsonError(res, 400, 'Status must be approved or rejected.')
        const [order] = await sql`
          UPDATE orders SET status = ${body.status}
          WHERE id = ${Number(body.id)}
          RETURNING id, status
        `
        if (!order) return jsonError(res, 404, 'Order not found.')
        return res.status(200).json({ order })
      }
      if (typeof body.trackingId !== 'string' || body.trackingId.length > 100) return jsonError(res, 400, 'Tracking ID is required and must be at most 100 characters.')
      const trackingId = body.trackingId.trim()
      if (!trackingId) return jsonError(res, 400, 'Tracking ID is required.')
      if (typeof body.packageWeight !== 'number' || !Number.isFinite(body.packageWeight) || body.packageWeight <= 0 || body.packageWeight > 100000) {
        return jsonError(res, 400, 'Package weight must be a positive number in grams.')
      }
      const [order] = await sql`
        UPDATE orders SET tracking_id = ${trackingId}, package_weight = ${body.packageWeight}
        WHERE id = ${Number(body.id)} AND status = 'approved'
        RETURNING id, tracking_id, package_weight
      `
      if (!order) return jsonError(res, 409, 'Approve the order before saving tracking and package weight.')
      return res.status(200).json({ order })
    }
    const orders = await sql`SELECT id, receiver_name, receiver_city, receiver_pin, receiver_address, receiver_mobile, receiver_state, saree_photos, payment_screenshot, status, tracking_id, package_weight, created_at FROM orders ORDER BY created_at DESC`
    return res.status(200).json({ orders })
  }
  res.setHeader('Allow', 'GET, POST, PATCH')
  return jsonError(res, 405, 'Method not allowed.')
}

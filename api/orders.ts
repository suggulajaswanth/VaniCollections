import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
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

function hashEditCode(code: string) {
  return createHash('sha256').update(code).digest('hex')
}

type ValidatedCustomerOrder = { name: string; city: string; pin: string; address: string; mobile: string; state: string; sareePhotos: string[]; paymentScreenshot: string }

function validateCustomerOrder(body: Record<string, unknown>): ValidatedCustomerOrder | { error: string } {
  const fields = ['receiver_name', 'receiver_city', 'receiver_pin', 'receiver_address', 'receiver_mobile', 'receiver_state'] as const
  const values = fields.map(field => body[field])
  if (values.some(value => typeof value !== 'string' || !value.trim() || value.length > MAX_FIELD_LENGTH)) {
    return { error: 'Please complete all delivery details.' }
  }
  const [name, city, pin, address, mobile, state] = values as string[]
  if (!/^\d{6}$/.test(pin.trim())) return { error: 'Enter a valid 6-digit PIN code.' }
  if (!/^[0-9+()\s-]{8,16}$/.test(mobile.trim())) return { error: 'Enter a valid mobile number.' }
  const sareePhotos = body.sareePhotos
  if (!Array.isArray(sareePhotos) || sareePhotos.length < 1 || sareePhotos.length > 8 || !sareePhotos.every(validBlobUrl)) {
    return { error: 'Add between 1 and 8 valid saree photos.' }
  }
  if (!validBlobUrl(body.paymentScreenshot)) return { error: 'Upload a valid payment confirmation screenshot.' }
  return { name: name.trim(), city: city.trim(), pin: pin.trim(), address: address.trim(), mobile: mobile.trim(), state: state.trim(), sareePhotos, paymentScreenshot: body.paymentScreenshot as string }
}

async function verifyCustomerImages(res: VercelResponse, sareePhotos: string[], paymentScreenshot: string) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    jsonError(res, 503, 'Image storage is not configured yet.')
    return false
  }
  try {
    const uploadedImages = await Promise.all([...sareePhotos, paymentScreenshot].map(url => head(url)))
    if (uploadedImages.some(image => !image.pathname.startsWith('orders/'))) {
      jsonError(res, 400, 'The uploaded images are invalid.')
      return false
    }
    return true
  } catch {
    jsonError(res, 400, 'One or more uploaded images could not be verified.')
    return false
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!process.env.DATABASE_URL) return jsonError(res, 503, 'Database is not configured yet.')
  if (req.method === 'POST') {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) as Record<string, unknown> : req.body as Record<string, unknown>
    if (!body || typeof body !== 'object') return jsonError(res, 400, 'Invalid order details.')
    const validated = validateCustomerOrder(body)
    if ('error' in validated) return jsonError(res, 400, validated.error)
    if (!await verifyCustomerImages(res, validated.sareePhotos as string[], validated.paymentScreenshot as string)) return
    const editCode = randomBytes(16).toString('hex')
    const sql = neon(process.env.DATABASE_URL)
    const [order] = await sql`
      INSERT INTO orders (receiver_name, receiver_city, receiver_pin, receiver_address, receiver_mobile, receiver_state, saree_photos, payment_screenshot, customer_edit_code_hash)
      VALUES (${validated.name}, ${validated.city}, ${validated.pin}, ${validated.address}, ${validated.mobile}, ${validated.state}, ${JSON.stringify(validated.sareePhotos)}, ${validated.paymentScreenshot}, ${hashEditCode(editCode)})
      RETURNING id, receiver_name, receiver_city, receiver_pin, receiver_address, receiver_mobile, receiver_state, saree_photos, payment_screenshot, status, created_at
    `
    return res.status(201).json({ order, editCode })
  }
  if (req.method === 'GET' && req.query.orderId && req.query.editCode) {
    const orderId = Number(req.query.orderId)
    const editCode = String(req.query.editCode)
    if (!Number.isSafeInteger(orderId) || orderId < 1 || !/^[a-f0-9]{32}$/.test(editCode)) return jsonError(res, 400, 'Enter a valid order number and edit code.')
    const sql = neon(process.env.DATABASE_URL)
    const [order] = await sql`
      SELECT id, receiver_name, receiver_city, receiver_pin, receiver_address, receiver_mobile, receiver_state, saree_photos, payment_screenshot, status, created_at
      FROM orders WHERE id = ${orderId} AND customer_edit_code_hash = ${hashEditCode(editCode)}
    `
    if (!order) return jsonError(res, 404, 'Order not found. Check the order number and edit code.')
    if (order.status !== 'pending') return jsonError(res, 409, 'This order can no longer be edited because it has already been reviewed. Please place a new order if you need to make changes.')
    return res.status(200).json({ order })
  }
  if (req.method === 'PATCH') {
    const body = (typeof req.body === 'string' ? JSON.parse(req.body) : req.body) as Record<string, unknown>
    if (body?.customerEditCode !== undefined) {
      const orderId = Number(body.id)
      if (!Number.isSafeInteger(orderId) || orderId < 1 || typeof body.customerEditCode !== 'string' || !/^[a-f0-9]{32}$/.test(body.customerEditCode)) {
        return jsonError(res, 400, 'Enter a valid order number and edit code.')
      }
      const validated = validateCustomerOrder(body)
      if ('error' in validated) return jsonError(res, 400, validated.error)
      if (!await verifyCustomerImages(res, validated.sareePhotos as string[], validated.paymentScreenshot as string)) return
      const sql = neon(process.env.DATABASE_URL)
      const [order] = await sql`
        UPDATE orders SET receiver_name = ${validated.name}, receiver_city = ${validated.city}, receiver_pin = ${validated.pin}, receiver_address = ${validated.address}, receiver_mobile = ${validated.mobile}, receiver_state = ${validated.state}, saree_photos = ${JSON.stringify(validated.sareePhotos)}, payment_screenshot = ${validated.paymentScreenshot}
        WHERE id = ${orderId} AND customer_edit_code_hash = ${hashEditCode(body.customerEditCode)} AND status = 'pending'
        RETURNING id, receiver_name, receiver_city, receiver_pin, receiver_address, receiver_mobile, receiver_state, saree_photos, payment_screenshot, status, created_at
      `
      if (!order) return jsonError(res, 409, 'Could not edit this order. Check the order number and edit code; only pending orders can be edited. If it has already been reviewed, please place a new order.')
      return res.status(200).json({ order })
    }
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

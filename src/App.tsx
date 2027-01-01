import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { upload } from '@vercel/blob/client'
import { unzipSync, zipSync } from 'fflate'
import './App.css'

type Order = {
  id: number
  receiver_name: string
  receiver_city: string
  receiver_pin: string
  receiver_address: string
  receiver_mobile: string
  receiver_state: string
  saree_photos: string[]
  payment_screenshot: string
  status: 'pending' | 'approved' | 'rejected'
  tracking_id: string | null
  package_weight: number | null
  created_at: string
}

type FormFields = Omit<Order, 'id' | 'saree_photos' | 'payment_screenshot' | 'status' | 'tracking_id' | 'package_weight' | 'created_at'>
type PackageDraft = { trackingId: string; weight: string }
type OrderDisplayFilter = 'all' | 'approved' | 'rejected' | 'pending' | 'shipment-pending'

const orderFilterOptions: { value: OrderDisplayFilter; label: string; shortLabel: string }[] = [
  { value: 'all', label: 'All orders', shortLabel: 'All' },
  { value: 'approved', label: 'Approved', shortLabel: 'Approved' },
  { value: 'rejected', label: 'Rejected', shortLabel: 'Rejected' },
  { value: 'pending', label: 'Pending', shortLabel: 'Pending' },
  { value: 'shipment-pending', label: 'Approved and shipment pending', shortLabel: 'Ship pending' },
]

async function downloadBulkWorkbook(orders: Order[], dateRangeLabel: string) {
  const exportableOrders = orders.filter(order => order.status === 'approved' && order.tracking_id?.trim() && order.package_weight && order.package_weight > 0)
  if (exportableOrders.length === 0) throw new Error('No approved orders have both tracking ID and package weight.')

  const response = await fetch('/VANI%20BULK%20FILE%2019.12.26.xlsx')
  if (!response.ok) throw new Error('Could not load the bulk Excel template.')
  const files = unzipSync(new Uint8Array(await response.arrayBuffer()))
  const sheetPath = 'xl/worksheets/sheet1.xml'
  const sharedStringsPath = 'xl/sharedStrings.xml'
  if (!files[sheetPath] || !files[sharedStringsPath]) throw new Error('The bulk Excel template is missing its worksheet or column headers.')

  const parser = new DOMParser()
  const serializer = new XMLSerializer()
  const mainNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const sheetDoc = parser.parseFromString(new TextDecoder().decode(files[sheetPath]), 'application/xml')
  const stringsDoc = parser.parseFromString(new TextDecoder().decode(files[sharedStringsPath]), 'application/xml')
  if (sheetDoc.querySelector('parsererror') || stringsDoc.querySelector('parsererror')) throw new Error('Could not read the bulk Excel template.')
  const sharedStrings = Array.from(stringsDoc.getElementsByTagNameNS(mainNs, 'si'), item =>
    Array.from(item.getElementsByTagNameNS(mainNs, 't'), text => text.textContent ?? '').join(''),
  )
  const sheetData = sheetDoc.getElementsByTagNameNS(mainNs, 'sheetData')[0]
  if (!sheetData) throw new Error('The Excel template has no worksheet data.')
  const rows = Array.from(sheetData.getElementsByTagNameNS(mainNs, 'row'))
  const headerCells = Array.from(rows[0]?.getElementsByTagNameNS(mainNs, 'c') ?? [])
  const columns = new Map<string, string>()
  for (const cell of headerCells) {
    const value = cell.getElementsByTagNameNS(mainNs, 'v')[0]?.textContent ?? ''
    const header = cell.getAttribute('t') === 's' ? sharedStrings[Number(value)] : value
    if (header) columns.set(header.trim().toUpperCase(), cell.getAttribute('r')?.replace(/[0-9]/g, '') ?? '')
  }
  const requiredHeaders = ['SERIAL NUMBER', 'BARCODE NO', 'PHYSICAL WEIGHT', 'RECEIVER CITY', 'RECEIVER PINCODE', 'RECEIVER NAME', 'RECEIVER ADD LINE 1', 'RECEIVER ADD LINE 2', 'RECEIVER ADD LINE 3', 'RECEIVER MOBILE NO', 'SENDER NAME', 'SENDER COMPANY NAME', 'RECEIVER STATE/UT']
  const missingHeaders = requiredHeaders.filter(header => !columns.has(header))
  if (missingHeaders.length) throw new Error(`Template is missing columns: ${missingHeaders.join(', ')}`)

  const findOrCreateCell = (row: Element, reference: string) => {
    const existing = Array.from(row.getElementsByTagNameNS(mainNs, 'c')).find(cell => cell.getAttribute('r') === reference)
    if (existing) return existing
    const cell = sheetDoc.createElementNS(mainNs, 'c')
    cell.setAttribute('r', reference)
    const targetColumn = reference.replace(/[0-9]/g, '')
    const nextCell = Array.from(row.getElementsByTagNameNS(mainNs, 'c')).find(candidate => {
      const candidateColumn = candidate.getAttribute('r')?.replace(/[0-9]/g, '') ?? ''
      return candidateColumn.localeCompare(targetColumn, undefined, { numeric: true }) > 0
    })
    row.insertBefore(cell, nextCell ?? null)
    return cell
  }
  const setCell = (row: Element, header: string, rowNumber: number, value: string | number) => {
    const cell = findOrCreateCell(row, `${columns.get(header)!}${rowNumber}`)
    while (cell.firstChild) cell.removeChild(cell.firstChild)
    if (typeof value === 'number') {
      cell.removeAttribute('t')
      const numericValue = sheetDoc.createElementNS(mainNs, 'v')
      numericValue.textContent = String(value)
      cell.appendChild(numericValue)
    } else {
      cell.setAttribute('t', 'inlineStr')
      const inline = sheetDoc.createElementNS(mainNs, 'is')
      const text = sheetDoc.createElementNS(mainNs, 't')
      if (value !== value.trim()) text.setAttribute('xml:space', 'preserve')
      text.textContent = value
      inline.appendChild(text)
      cell.appendChild(inline)
    }
  }
  const templateRow = rows[1]
  if (!templateRow) throw new Error('The Excel template has no order-entry row.')
  exportableOrders.forEach((order, index) => {
    const rowNumber = index + 2
    let row = rows[index + 1]
    if (!row) {
      row = templateRow.cloneNode(true) as Element
      row.setAttribute('r', String(rowNumber))
      for (const cell of Array.from(row.getElementsByTagNameNS(mainNs, 'c'))) {
        const column = cell.getAttribute('r')?.replace(/[0-9]/g, '') ?? ''
        cell.setAttribute('r', `${column}${rowNumber}`)
      }
      sheetData.appendChild(row)
    }

    setCell(row, 'SERIAL NUMBER', rowNumber, index + 1)
    setCell(row, 'BARCODE NO', rowNumber, order.tracking_id!.trim())
    setCell(row, 'PHYSICAL WEIGHT', rowNumber, order.package_weight!)
    setCell(row, 'RECEIVER CITY', rowNumber, order.receiver_city)
    setCell(row, 'RECEIVER PINCODE', rowNumber, order.receiver_pin)
    setCell(row, 'RECEIVER NAME', rowNumber, order.receiver_name)
    setCell(row, 'RECEIVER ADD LINE 1', rowNumber, order.receiver_address)
    setCell(row, 'RECEIVER ADD LINE 2', rowNumber, '')
    setCell(row, 'RECEIVER ADD LINE 3', rowNumber, '')
    setCell(row, 'RECEIVER MOBILE NO', rowNumber, order.receiver_mobile)
    setCell(row, 'SENDER NAME', rowNumber, 'Vani Collections')
    setCell(row, 'SENDER COMPANY NAME', rowNumber, 'Vani collections')
    setCell(row, 'RECEIVER STATE/UT', rowNumber, order.receiver_state)
  })

  const dimension = sheetDoc.getElementsByTagNameNS(mainNs, 'dimension')[0]
  if (dimension) dimension.setAttribute('ref', `A1:AV${Math.max(rows.length, exportableOrders.length + 1)}`)
  files[sheetPath] = new TextEncoder().encode(serializer.serializeToString(sheetDoc))
  const blob = new Blob([zipSync(files)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `vani-bulk-orders-${dateRangeLabel}.xlsx`
  link.click()
  URL.revokeObjectURL(url)
}

const localDateString = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

const initialFields: FormFields = {
  receiver_city: '',
  receiver_pin: '',
  receiver_name: '',
  receiver_address: '',
  receiver_mobile: '',
  receiver_state: '',
}

function Icon({ name, size = 20 }: { name: string; size?: number }) {
  const common = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true as const }
  if (name === 'arrow') return <svg {...common}><path d="M5 12h14M12 5l7 7-7 7" /></svg>
  if (name === 'upload') return <svg {...common}><path d="M12 16V4m-5 5 5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" /></svg>
  if (name === 'image') return <svg {...common}><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>
  if (name === 'search') return <svg {...common}><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4.5 4.5"/></svg>
  if (name === 'filter') return <svg {...common}><path d="M4 6h16M7 12h10m-7 6h4"/><circle cx="8" cy="6" r="1.5" fill="currentColor"/><circle cx="15" cy="12" r="1.5" fill="currentColor"/></svg>
  if (name === 'refresh') return <svg {...common}><path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.6 9a7 7 0 0 1 11.6-2L20 12M4 12l2.8 5a7 7 0 0 0 11.6-2"/></svg>
  if (name === 'check') return <svg {...common}><path d="m5 12 4 4L19 6"/></svg>
  if (name === 'lock') return <svg {...common}><rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>
  if (name === 'spark') return <svg {...common}><path d="m12 3 1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2L12 3Z"/><path d="m19 14 1.1 2.9L23 18l-2.9 1.1L19 22l-1.1-2.9L15 18l2.9-1.1L19 14Z"/></svg>
  return <svg {...common}><path d="M3 10h18M5 10V6l7-3 7 3v4M5 10v10h14V10M9 20v-6h6v6"/></svg>
}

function App() {
  const [view, setView] = useState<'customer' | 'admin'>('customer')
  const [fields, setFields] = useState(initialFields)
  const [sarees, setSarees] = useState<File[]>([])
  const [savedSarees, setSavedSarees] = useState<string[]>([])
  const [payment, setPayment] = useState<File | null>(null)
  const [savedPayment, setSavedPayment] = useState<string | null>(null)
  const [editingCustomerOrder, setEditingCustomerOrder] = useState<{ id: number; code: string } | null>(null)
  const [customerEditLookupOpen, setCustomerEditLookupOpen] = useState(false)
  const [customerEditOrderId, setCustomerEditOrderId] = useState('')
  const [customerEditCode, setCustomerEditCode] = useState('')
  const [customerEditError, setCustomerEditError] = useState('')
  const [customerEditLoading, setCustomerEditLoading] = useState(false)
  const [customerEditInfo, setCustomerEditInfo] = useState<{ id: number; code: string } | null>(null)
  const [lastSaveWasEdit, setLastSaveWasEdit] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [orders, setOrders] = useState<Order[]>([])
  const [adminKey, setAdminKey] = useState('')
  const [authenticated, setAuthenticated] = useState(false)
  const [adminError, setAdminError] = useState('')
  const [query, setQuery] = useState('')
  const [orderDisplayFilter, setOrderDisplayFilter] = useState<OrderDisplayFilter>('all')
  const [orderFilterOpen, setOrderFilterOpen] = useState(false)
  const [selectedFromDate, setSelectedFromDate] = useState(() => localDateString(new Date()))
  const [selectedToDate, setSelectedToDate] = useState(() => localDateString(new Date()))
  const [updatingOrder, setUpdatingOrder] = useState<number | null>(null)
  const [loadingOrders, setLoadingOrders] = useState(false)
  const [loggingIn, setLoggingIn] = useState(false)
  const [exportingExcel, setExportingExcel] = useState(false)
  const [editingPackageId, setEditingPackageId] = useState<number | null>(null)
  const [packageDrafts, setPackageDrafts] = useState<Record<number, PackageDraft>>({})
  const [previewImage, setPreviewImage] = useState<{ url: string; alt: string } | null>(null)
  const [orderStatusConfirmation, setOrderStatusConfirmation] = useState<{ order: Order; status: 'approved' | 'rejected' } | null>(null)
  const [orderConfirmed, setOrderConfirmed] = useState(false)
  const sareeInput = useRef<HTMLInputElement>(null)
  const paymentInput = useRef<HTMLInputElement>(null)
  const printSheet = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!previewImage && !orderStatusConfirmation && !orderConfirmed && !customerEditLookupOpen && !orderFilterOpen) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPreviewImage(null)
        setOrderStatusConfirmation(null)
        setOrderConfirmed(false)
        setCustomerEditLookupOpen(false)
        setOrderFilterOpen(false)
      }
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [previewImage, orderStatusConfirmation, orderConfirmed, customerEditLookupOpen, orderFilterOpen])

  const loadOrders = useCallback(async (key: string) => {
    setLoadingOrders(true)
    try {
      const response = await fetch('/api/orders', { headers: { Authorization: `Bearer ${key}` } })
      const data = await response.json() as { orders?: Order[]; error?: string }
      if (!response.ok) throw new Error(data.error || 'Could not load orders')
      setOrders(data.orders || [])
    } finally {
      setLoadingOrders(false)
    }
  }, [])


  const handleFiles = (files: FileList | null, type: 'saree' | 'payment') => {
    if (!files) return
    const selected = Array.from(files)
    const allowed = selected.filter(file => file.type.startsWith('image/'))
    if (allowed.length !== selected.length) setMessage('Please choose image files only.')
    if (type === 'saree') {
      const remaining = Math.max(0, 8 - savedSarees.length - sarees.length)
      if (allowed.length > remaining) setMessage(`You can add up to ${remaining} more saree photo${remaining === 1 ? '' : 's'}.`)
      setSarees(current => [...current, ...allowed].slice(0, remaining))
    } else if (allowed[0]) setPayment(allowed[0])
  }

  const showCustomerEditLookup = () => {
    setCustomerEditError('')
    try {
      const last = localStorage.getItem('vani-last-order-edit')
      if (last) {
        const saved = JSON.parse(last) as { id: number; code: string }
        setCustomerEditOrderId(String(saved.id))
        setCustomerEditCode(saved.code)
      }
    } catch { /* Continue with manual lookup. */ }
    setCustomerEditLookupOpen(true)
  }

  const closeCustomerEditLookup = () => {
    setCustomerEditLookupOpen(false)
    setCustomerEditError('')
  }

  const openCustomerOrder = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setCustomerEditError('')
    setCustomerEditLoading(true)
    try {
      const response = await fetch(`/api/orders?orderId=${encodeURIComponent(customerEditOrderId)}&editCode=${encodeURIComponent(customerEditCode)}`)
      const data = await response.json() as { order?: Order; error?: string }
      if (!response.ok || !data.order) throw new Error(data.error || 'Could not find that order.')
      const order = data.order
      setFields({ receiver_name: order.receiver_name, receiver_city: order.receiver_city, receiver_pin: order.receiver_pin, receiver_address: order.receiver_address, receiver_mobile: order.receiver_mobile, receiver_state: order.receiver_state })
      setSavedSarees(order.saree_photos)
      setSavedPayment(order.payment_screenshot)
      setEditingCustomerOrder({ id: order.id, code: customerEditCode })
      setCustomerEditInfo(null)
      setCustomerEditLookupOpen(false)
      setMessage('Your order is loaded. Make changes below and save when you are ready.')
      document.getElementById('order-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    } catch (error) {
      setCustomerEditError(error instanceof Error ? error.message : 'Could not load that order.')
    } finally { setCustomerEditLoading(false) }
  }

  const cancelCustomerEdit = () => {
    setEditingCustomerOrder(null)
    setFields(initialFields)
    setSarees([])
    setSavedSarees([])
    setPayment(null)
    setSavedPayment(null)
    setMessage('')
    if (sareeInput.current) sareeInput.current.value = ''
    if (paymentInput.current) paymentInput.current.value = ''
  }

  const submitOrder = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setMessage('')
    if (savedSarees.length + sarees.length === 0) { setMessage('Please add at least one saree photo.'); return }
    if (!payment && !savedPayment) { setMessage('Please upload your payment confirmation screenshot.'); return }
    setBusy(true)
    try {
      const uploadImage = async (file: File) => {
        try {
          const result = await upload(`orders/${crypto.randomUUID()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`, file, {
            access: 'public', handleUploadUrl: '/api/upload',
            clientPayload: JSON.stringify({ contentType: file.type }),
          })
          return result.url
        } catch (error) {
          const message = error instanceof Error ? error.message : ''
          if (message.includes('retrieve the client token')) {
            throw new Error('Vercel could not issue an image upload token. Check that BLOB_READ_WRITE_TOKEN is enabled for this deployment, then check Vercel → Logs → Functions → /api/upload for the exact error.', { cause: error })
          }
          throw error
        }
      }
      const [newSareePhotos, newPaymentScreenshot] = await Promise.all([
        Promise.all(sarees.map(uploadImage)), payment ? uploadImage(payment) : Promise.resolve(null),
      ])
      const sareePhotos = [...savedSarees, ...newSareePhotos]
      const paymentScreenshot = newPaymentScreenshot ?? savedPayment
      if (!paymentScreenshot) throw new Error('Please upload your payment confirmation screenshot.')
      const editing = editingCustomerOrder
      setLastSaveWasEdit(Boolean(editing))
      const response = await fetch('/api/orders', {
        method: editing ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...fields, sareePhotos, paymentScreenshot, ...(editing ? { id: editing.id, customerEditCode: editing.code } : {}) }),
      })
      const data = await response.json() as { order?: Order; editCode?: string; error?: string }
      if (!response.ok || !data.order) throw new Error(data.error || 'Could not save your order')
      const editInfo = editing ? { id: editing.id, code: editing.code } : data.editCode ? { id: data.order.id, code: data.editCode } : null
      setCustomerEditInfo(editInfo)
      if (editInfo) {
        try {
          localStorage.setItem(`vani-order-edit-${editInfo.id}`, editInfo.code)
          localStorage.setItem('vani-last-order-edit', JSON.stringify(editInfo))
        } catch { /* Storage may be unavailable. */ }
      }
      setFields(initialFields)
      setSarees([])
      setSavedSarees([])
      setPayment(null)
      setSavedPayment(null)
      setEditingCustomerOrder(null)
      if (sareeInput.current) sareeInput.current.value = ''
      if (paymentInput.current) paymentInput.current.value = ''
      setMessage('')
      setOrderConfirmed(true)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Something went wrong. Please try again.')
    } finally { setBusy(false) }
  }

  const adminLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    setAdminError('')
    setLoggingIn(true)
    try { await loadOrders(adminKey); setAuthenticated(true); setAdminError('') }
    catch (error) { setAdminError(error instanceof Error ? error.message : 'Unable to sign in') }
    finally { setLoggingIn(false) }
  }

  const ordersForDay = orders.filter(order => {
    const orderDay = localDateString(new Date(order.created_at))
    return (!selectedFromDate || orderDay >= selectedFromDate) && (!selectedToDate || orderDay <= selectedToDate)
  })
  const validDateRange = Boolean(selectedFromDate && selectedToDate && selectedFromDate <= selectedToDate)
  const dateRangeLabel = `${selectedFromDate || 'all-dates'}-to-${selectedToDate || 'all-dates'}`
  const filteredOrders = ordersForDay.filter(order => {
    const matchesSearch = `${order.receiver_name} ${order.receiver_city} ${order.receiver_mobile} ${order.receiver_state}`.toLowerCase().includes(query.toLowerCase())
    const matchesStatus = orderDisplayFilter === 'all'
      || order.status === orderDisplayFilter
      || (orderDisplayFilter === 'shipment-pending' && order.status === 'approved' && (!order.tracking_id?.trim() || !order.package_weight))
    return matchesSearch && matchesStatus
  })
  const approvedOrders = ordersForDay.filter(order => order.status === 'approved')

  const updateOrderStatus = async (id: number, status: 'approved' | 'rejected') => {
    setUpdatingOrder(id)
    setAdminError('')
    try {
      const response = await fetch('/api/orders', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, status }),
      })
      const data = await response.json() as { error?: string }
      if (!response.ok) throw new Error(data.error || 'Could not update order status.')
      setOrders(current => current.map(order => order.id === id ? { ...order, status } : order))
    } catch (error) {
      setAdminError(error instanceof Error ? error.message : 'Could not update order status.')
    } finally {
      setUpdatingOrder(null)
    }
  }

  const exportBulkOrders = async () => {
    if (!validDateRange) {
      setAdminError('Choose a valid date range: the start date must be on or before the end date.')
      return
    }
    setExportingExcel(true)
    setAdminError('')
    try {
      await downloadBulkWorkbook(approvedOrders, dateRangeLabel)
    } catch (error) {
      setAdminError(error instanceof Error ? error.message : 'Could not generate bulk Excel.')
    } finally {
      setExportingExcel(false)
    }
  }

  const printApprovedLabels = () => {
    if (!validDateRange) {
      setAdminError('Choose a valid date range: the start date must be on or before the end date.')
      return
    }
    const previousTitle = document.title
    document.title = `${dateRangeLabel}-orders-vani-collections`

    const originalLabels = Array.from(printSheet.current?.querySelectorAll<HTMLElement>('.address-label') ?? [])
    const measurementSheet = printSheet.current?.cloneNode(true) as HTMLDivElement | undefined
    if (measurementSheet) {
      Object.assign(measurementSheet.style, { display: 'block', position: 'fixed', left: '-10000px', top: '0', width: '194mm', visibility: 'hidden' })
      measurementSheet.querySelectorAll<HTMLElement>('.print-page').forEach(page => {
        Object.assign(page.style, { display: 'grid', width: '194mm', height: '260mm', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gridTemplateRows: '120mm', gap: '5mm' })
      })
      measurementSheet.querySelectorAll<HTMLElement>('.address-label').forEach(label => {
        Object.assign(label.style, { display: 'flex', width: '100%', height: '120mm', boxSizing: 'border-box', padding: '4mm', flexDirection: 'column', justifyContent: 'space-between', overflow: 'hidden', fontFamily: 'Arial, sans-serif' })
        const recipient = label.querySelector<HTMLElement>('.label-recipient')
        const footer = label.querySelector<HTMLElement>('.label-footer')
        if (recipient) {
          Object.assign(recipient.style, { display: 'block', flex: '0 0 auto', lineHeight: '1.2', overflowWrap: 'anywhere', fontSize: '28px' })
          recipient.querySelectorAll('p').forEach(line => Object.assign((line as HTMLElement).style, { margin: '1.5mm 0' }))
        }
        if (footer) {
          Object.assign(footer.style, { display: 'block', flex: '0 0 auto', lineHeight: '1.18', overflowWrap: 'anywhere', textAlign: 'center', fontSize: '18px' })
          footer.querySelectorAll('p').forEach(line => Object.assign((line as HTMLElement).style, { margin: '1mm 0', textAlign: 'center' }))
          footer.querySelectorAll('strong').forEach(line => Object.assign((line as HTMLElement).style, { display: 'block', textAlign: 'center', marginTop: '.7mm' }))
        }
      })
      document.body.append(measurementSheet)
      measurementSheet.querySelectorAll<HTMLElement>('.address-label').forEach((label, index) => {
        const recipient = label.querySelector<HTMLElement>('.label-recipient')
        const footer = label.querySelector<HTMLElement>('.label-footer')
        const actual = originalLabels[index]
        if (!recipient || !footer || !actual) return
        let recipientSize = 28
        let footerSize = 18
        const availableHeight = label.clientHeight - Number.parseFloat(getComputedStyle(label).paddingTop) - Number.parseFloat(getComputedStyle(label).paddingBottom)
        while (recipient.scrollHeight + footer.scrollHeight > availableHeight && (recipientSize > 11 || footerSize > 9)) {
          if (recipientSize > 11) recipientSize -= 0.5
          if (footerSize > 9) footerSize -= 0.5
          recipient.style.fontSize = `${recipientSize}px`
          footer.style.fontSize = `${footerSize}px`
        }
        actual.querySelector<HTMLElement>('.label-recipient')!.style.fontSize = `${recipientSize}px`
        actual.querySelector<HTMLElement>('.label-footer')!.style.fontSize = `${footerSize}px`
      })
      measurementSheet.remove()
    }

    const restoreTitle = () => {
      document.title = previousTitle
      originalLabels.forEach(label => {
        label.querySelector<HTMLElement>('.label-recipient')?.style.removeProperty('font-size')
        label.querySelector<HTMLElement>('.label-footer')?.style.removeProperty('font-size')
      })
      window.removeEventListener('afterprint', restoreTitle)
    }
    window.addEventListener('afterprint', restoreTitle)
    window.requestAnimationFrame(() => window.print())
  }

  const savePackageDetails = async (order: Order, draft: PackageDraft) => {
    const trackingId = draft.trackingId.trim()
    const packageWeight = Number(draft.weight)
    if (!trackingId) {
      setAdminError('Enter a tracking ID before saving.')
      return
    }
    if (!/^[0-9]+$/.test(draft.weight) || !Number.isSafeInteger(packageWeight) || packageWeight <= 0 || packageWeight > 100000) {
      setAdminError('Enter a whole package weight between 1 and 100,000 grams.')
      return
    }
    setUpdatingOrder(order.id)
    setAdminError('')
    try {
      const response = await fetch('/api/orders', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: order.id, trackingId, packageWeight }),
      })
      const data = await response.json() as { error?: string }
      if (!response.ok) throw new Error(data.error || 'Could not save package details.')
      setOrders(current => current.map(item => item.id === order.id ? { ...item, tracking_id: trackingId, package_weight: packageWeight } : item))
      setEditingPackageId(null)
      setPackageDrafts(current => {
        const next = { ...current }
        delete next[order.id]
        return next
      })
    } catch (error) {
      setAdminError(error instanceof Error ? error.message : 'Could not save package details.')
    } finally {
      setUpdatingOrder(null)
    }
  }

  return (
    <div className="site-shell">
      <header className="topbar">
        <a className="brand" href="#top" onClick={() => setView('customer')} aria-label="Vani Collections home">
          <span className="brand-mark"><Icon name="spark" size={21} /></span>
          <span><strong>VANI</strong><small>COLLECTIONS</small></span>
        </a>
        <div className="topbar-note"><span className="status-dot" /> A little tradition, a lot of love</div>
        <button className="admin-link" onClick={() => { setView(view === 'admin' ? 'customer' : 'admin'); setMessage('') }}>
          {view === 'admin' ? 'Customer form' : <><Icon name="lock" size={15} /> Admin</>}
        </button>
      </header>

      {view === 'customer' ? <>
        <main id="top">
          <section className="hero">
            <div className="hero-copy">
              <div className="eyebrow"><span /> MADE FOR YOUR MOMENTS</div>
              <h1>Tradition,<br />wrapped <em>with love.</em></h1>
              <p className="hero-description">Your beautiful sarees are almost on their way. Share your delivery details and order photos below.</p>
              <div className="hero-promise"><span><Icon name="check" size={15} /></span> Carefully packed. Sent with love.</div>
              <img className="customer-brand-image" src="/image.png" alt="Vani Collections" />
            </div>

          </section>

          <section className="form-section" id="order-form">
            <div className="form-intro"><div className="eyebrow"><span /> YOUR ORDER, YOUR WAY</div><h2>Let’s get it <em>to you.</em></h2><p>Just a few details and we’ll take it from here.</p></div>
            <aside className="customer-edit-card"><span className="customer-edit-card-icon"><Icon name="spark" size={19}/></span><div className="customer-edit-card-copy"><strong>Already placed an order?</strong><span>Update your delivery details or photos before our team reviews it.</span></div><button type="button" className="customer-edit-link" onClick={showCustomerEditLookup}>Edit order <Icon name="arrow" size={16}/></button></aside>
            {customerEditLookupOpen && <div className="customer-edit-backdrop" role="presentation" onClick={event=>{if(event.target===event.currentTarget)closeCustomerEditLookup()}}><section className="customer-edit-lookup" role="dialog" aria-modal="true" aria-labelledby="customer-edit-title" aria-describedby="customer-edit-description"><button type="button" className="customer-edit-close" aria-label="Close edit order dialog" onClick={closeCustomerEditLookup}>×</button><span className="customer-edit-dialog-icon"><Icon name="spark" size={21}/></span><h2 id="customer-edit-title">Find your order</h2><p id="customer-edit-description">Enter both the order number and private edit code from your confirmation popup. You’ll need both to find your order. You can edit it while it’s still pending review.</p><form onSubmit={openCustomerOrder}><label className="field"><span>Order number</span><input required inputMode="numeric" autoComplete="off" value={customerEditOrderId} onChange={event=>setCustomerEditOrderId(event.target.value.replace(/[^0-9]/g,''))} placeholder="For example, 123"/></label><label className="field"><span>Private edit code</span><input required autoCapitalize="none" autoComplete="off" maxLength={32} value={customerEditCode} onChange={event=>setCustomerEditCode(event.target.value.trim())} placeholder="32-character code"/></label>{customerEditError && <div className="form-message error" role="alert">{customerEditError}</div>}<button className="submit-button" type="submit" disabled={customerEditLoading}>{customerEditLoading?<><span className="loading-spinner" aria-hidden="true"/> Finding order…</>:'Find my order'}</button></form><div className="customer-edit-help"><Icon name="lock" size={15}/><span>Your edit code is private. Only someone with both details can access this order.</span></div></section></div>}
            <form className="order-form" onSubmit={submitOrder}>
              <div className="form-heading"><span className="step-number">01</span><div><h3>Delivery details</h3><p>Where should we send your Vani parcel?</p></div></div>
              <div className="field-grid">
                <label className="field field-wide"><span>Receiver’s full name <b>*</b></span><input required autoComplete="name" placeholder="Name as it appears on the door" value={fields.receiver_name} onChange={e => setFields({...fields, receiver_name:e.target.value})}/></label>
                <label className="field"><span>Mobile number <b>*</b></span><input required type="tel" inputMode="numeric" pattern="[0-9+() -]{8,16}" autoComplete="tel" placeholder="10-digit mobile number" value={fields.receiver_mobile} onChange={e => setFields({...fields, receiver_mobile:e.target.value})}/></label>
                <label className="field"><span>PIN code <b>*</b></span><input required inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="postal-code" placeholder="6-digit PIN code" value={fields.receiver_pin} onChange={e => setFields({...fields, receiver_pin:e.target.value})}/></label>
                <label className="field field-wide"><span>Full delivery address <b>*</b></span><textarea required rows={3} autoComplete="street-address" placeholder="House / flat, street, area, landmark" value={fields.receiver_address} onChange={e => setFields({...fields, receiver_address:e.target.value})}/></label>
                <label className="field"><span>City <b>*</b></span><input required autoComplete="address-level2" placeholder="Your city" value={fields.receiver_city} onChange={e => setFields({...fields, receiver_city:e.target.value})}/></label>
                <label className="field"><span>State <b>*</b></span><input required autoComplete="address-level1" placeholder="Your state" value={fields.receiver_state} onChange={e => setFields({...fields, receiver_state:e.target.value})}/></label>
              </div>

              <div className="form-heading media-heading"><span className="step-number">02</span><div><h3>Order & payment photos</h3><p>Help us match your order and confirm payment.</p></div></div>
              <div className="upload-grid">
                <div className="upload-block"><div className="upload-title"><span>Saree photos <b>*</b></span><small>{savedSarees.length + sarees.length}/8 PHOTOS</small></div><button className="upload-zone" type="button" onClick={() => sareeInput.current?.click()} onDragOver={e => e.preventDefault()} onDrop={e => {e.preventDefault();handleFiles(e.dataTransfer.files,'saree')}}><span className="upload-icon"><Icon name="image" size={21}/></span><strong>Choose saree photos</strong><span>or drag and drop here</span><small>JPG, PNG · up to 4 MB each</small></button><input ref={sareeInput} className="visually-hidden" type="file" accept="image/*" multiple onChange={e => handleFiles(e.target.files,'saree')}/>{savedSarees.length > 0 && <div className="file-list">{savedSarees.map((url,index)=><div className="file-chip" key={url}><Icon name="check" size={14}/><span>Saved photo {index+1}</span><button type="button" aria-label={`Remove saved photo ${index+1}`} onClick={()=>setSavedSarees(current=>current.filter((_,i)=>i!==index))}>×</button></div>)}</div>}{sarees.length > 0 && <div className="file-list">{sarees.map((file,index)=><div className="file-chip" key={`${file.name}-${index}`}><Icon name="check" size={14}/><span>{file.name}</span><button type="button" aria-label={`Remove ${file.name}`} onClick={()=>setSarees(current=>current.filter((_,i)=>i!==index))}>×</button></div>)}</div>}</div>
                <div className="upload-block"><div className="upload-title"><span>Payment confirmation <b>*</b></span><small>SCREENSHOT</small></div><button className={`upload-zone payment-zone ${payment || savedPayment ? 'has-file' : ''}`} type="button" onClick={() => paymentInput.current?.click()}><span className="upload-icon"><Icon name={payment || savedPayment ? 'check' : 'upload'} size={21}/></span><strong>{payment ? payment.name : savedPayment ? 'Payment screenshot saved' : 'Upload payment screenshot'}</strong><span>{payment || savedPayment ? 'Tap to replace the screenshot' : 'Your successful payment screen'}</span><small>JPG, PNG · up to 4 MB</small></button><input ref={paymentInput} className="visually-hidden" type="file" accept="image/*" onChange={e => handleFiles(e.target.files,'payment')}/></div>
              </div>
              {message && <div className={`form-message ${message.startsWith('Your order') ? 'success' : 'error'}`} role="status">{message}</div>}
              <div className="submit-row"><button className="submit-button" type="submit" disabled={busy}>{busy ? <><span className="loading-spinner" aria-hidden="true"/> Saving your details…</> : <>{editingCustomerOrder ? 'Save order changes' : 'Send my order details'} <Icon name="arrow" size={17}/></>}</button>{editingCustomerOrder && <button className="customer-edit-cancel" type="button" onClick={cancelCustomerEdit}>Cancel editing</button>}<span><Icon name="lock" size={14}/> Your details are only shared with our team.</span></div>
            </form>
          </section>
          {orderConfirmed && <div className="confirm-backdrop" role="presentation" onClick={event=>{if(event.target===event.currentTarget)setOrderConfirmed(false)}}><section className="confirm-modal customer-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="customer-confirm-title" aria-describedby="customer-confirm-description"><button type="button" className="image-preview-close customer-confirm-close" aria-label="Close order confirmation" onClick={()=>setOrderConfirmed(false)}>×</button><span className="confirm-icon confirm-icon-approve" aria-hidden="true">✓</span><h2 id="customer-confirm-title">{lastSaveWasEdit ? 'Order updated!' : 'Order confirmed!'}</h2><p id="customer-confirm-description">{lastSaveWasEdit ? 'Your changes have been saved. Our team will review the updated order.' : 'Your order details and payment screenshot have been submitted. Our team will review them and get back to you.'}</p>{customerEditInfo && <div className="customer-edit-code"><strong>Order number: {customerEditInfo.id}</strong><span>Private edit code</span><code>{customerEditInfo.code}</code><small>Save both the order number and this private edit code. Take a screenshot of this confirmation and keep it for later—you’ll need both details to edit your order.</small></div>}<div className="confirm-actions">{customerEditInfo && <button type="button" className="confirm-cancel" onClick={()=>{setOrderConfirmed(false);setCustomerEditOrderId(String(customerEditInfo.id));setCustomerEditCode(customerEditInfo.code);setCustomerEditLookupOpen(true);document.getElementById('order-form')?.scrollIntoView({behavior:'smooth',block:'start'})}}>Edit this order</button>}<button type="button" className="confirm-reject confirm-approve" onClick={()=>{setOrderConfirmed(false);document.getElementById('order-form')?.scrollIntoView({behavior:'smooth',block:'start'})}}>Continue ordering</button></div></section></div>}
        </main>
        <footer className="site-footer"><a className="brand footer-brand" href="#top"><span className="brand-mark"><Icon name="spark" size={18}/></span><span><strong>VANI</strong><small>COLLECTIONS</small></span></a><span>Made with love, for the moments you’ll remember.</span><a className="whatsapp-contact" href="https://wa.me/919494730968" target="_blank" rel="noreferrer">WhatsApp: 9494730968</a><span>© Vani Collections</span></footer>
      </> : <main className={`admin-main ${authenticated ? 'admin-orders-view' : ''}`} id="top">{!authenticated && <div className="admin-header"><div><div className="eyebrow"><span/> ORDER MANAGEMENT</div><h1>Your orders,<br/><em>all in one place.</em></h1></div><span className="order-count">{orders.length} TOTAL ORDERS</span></div>}
        {!authenticated ? <form className="admin-login" onSubmit={adminLogin}><span className="login-icon"><Icon name="lock" size={22}/></span><h2>Welcome back.</h2><p>Enter your admin password to view submitted orders.</p><label className="field"><span>Admin password</span><input required type="password" placeholder="Enter your password" value={adminKey} onChange={e=>setAdminKey(e.target.value)}/></label>{adminError&&<div className="form-message error">{adminError}</div>}<button className="submit-button" type="submit" disabled={loggingIn}>{loggingIn?<><span className="loading-spinner" aria-hidden="true"/> Loading orders…</>:<>Open dashboard <Icon name="arrow" size={17}/></>}</button></form> : <section className="dashboard"><div className="dashboard-toolbar"><div className="dashboard-heading"><h2>Submitted orders</h2><p>Review payment screenshots, decide order status, and print approved labels.</p></div><div className="toolbar-actions"><div className="date-range-filter"><label className="day-filter">From<input aria-label="Start date for orders and exports" type="date" value={selectedFromDate} onChange={e=>setSelectedFromDate(e.target.value)}/></label><label className="day-filter">To<input aria-label="End date for orders and exports" type="date" value={selectedToDate} onChange={e=>setSelectedToDate(e.target.value)}/></label></div><div className="search-refresh-row"><label className="order-search"><span className="order-search-label">Search orders</span><span className="order-search-input"><Icon name="search" size={19}/><input aria-label="Search orders by name, city, mobile, or state" placeholder="Name, city, mobile, or state" value={query} onChange={e=>setQuery(e.target.value)}/>{query&&<button type="button" className="clear-search" aria-label="Clear search" onClick={()=>setQuery('')}>×</button>}</span></label><div className="order-filter-wrap"><button type="button" className={`order-filter-button ${orderDisplayFilter!=='all'?'is-active':''}`} aria-label="Filter displayed orders" aria-haspopup="menu" aria-expanded={orderFilterOpen} onClick={()=>setOrderFilterOpen(open=>!open)}><span className="filter-button-heading"><Icon name="filter" size={13}/><span className="filter-button-label">Filter</span></span><span className="filter-current-label">{orderFilterOptions.find(option=>option.value===orderDisplayFilter)?.shortLabel}</span></button>{orderFilterOpen&&<div className="order-filter-menu" role="menu" aria-label="Filter orders by status">{orderFilterOptions.map(option=><button type="button" role="menuitemradio" aria-checked={orderDisplayFilter===option.value} className={orderDisplayFilter===option.value?'selected':''} key={option.value} onClick={()=>{setOrderDisplayFilter(option.value);setOrderFilterOpen(false)}}><span>{option.label}</span>{orderDisplayFilter===option.value&&<Icon name="check" size={16}/>}</button>)}</div>}</div><button type="button" className="refresh-button refresh-icon-button" aria-label={loadingOrders?'Refreshing orders':'Refresh orders'} title={loadingOrders?'Refreshing orders':'Refresh orders'} disabled={loadingOrders} onClick={()=>loadOrders(adminKey).catch((error:Error)=>setAdminError(error.message))}>{loadingOrders?<><span className="loading-spinner" aria-hidden="true"/> Refreshing…</>:'Refresh orders'}</button></div></div></div><div className="approval-toolbar"><span>{filteredOrders.length} orders · {approvedOrders.length} approved for labels · {approvedOrders.filter(order=>!order.tracking_id||!order.package_weight).length} missing shipping details</span><div className="approval-actions"><button className="refresh-button action-button" disabled={approvedOrders.length===0} title="Choose Save as PDF in the print dialog" onClick={printApprovedLabels}>Save approved orders as PDF</button><button className="refresh-button action-button" disabled={exportingExcel||approvedOrders.filter(order=>order.tracking_id&&order.package_weight).length===0} onClick={()=>void exportBulkOrders()}>{exportingExcel?<><span className="loading-spinner" aria-hidden="true"/> Preparing Excel…</>:'Download bulk Excel'}</button></div></div>{adminError&&<div className="form-message error">{adminError}</div>}{filteredOrders.length===0?<div className="empty-state"><span className="login-icon"><Icon name="image" size={22}/></span><h3>{orders.length===0?'No orders just yet.':'No matching orders.'}</h3><p>{orders.length===0?'New customer submissions will show up here.':'Try a different name, city or mobile number.'}</p></div>:<div className="orders-grid">{filteredOrders.map(order=><article className="order-card" key={order.id}><div className="order-card-head"><div><span className="order-id">ORDER #{String(order.id).padStart(4,'0')}</span><h3>{order.receiver_name}</h3></div><time>{new Date(order.created_at).toLocaleString('en-IN',{dateStyle:'medium',timeStyle:'short'})}</time></div><div className="order-details"><p><strong>Phone</strong><a href={`tel:${order.receiver_mobile}`}>{order.receiver_mobile}</a></p><p><strong>Address</strong><span>{order.receiver_address}, {order.receiver_city}, {order.receiver_state} {order.receiver_pin}</span></p></div><div className="order-status-row"><span className={`status-badge status-${order.status}`}>{order.status}</span><div><button className="decision-button approve-button" disabled={updatingOrder===order.id||order.status==='approved'} onClick={()=>setOrderStatusConfirmation({order,status:'approved'})}>{updatingOrder===order.id?<><span className="loading-spinner" aria-hidden="true"/> Saving…</>:'Approve'}</button><button className="decision-button reject-button" disabled={updatingOrder===order.id||order.status==='rejected'} onClick={()=>{if(order.status==='approved'){setOrderStatusConfirmation({order,status:'rejected'});return}void updateOrderStatus(order.id,'rejected')}}>{updatingOrder===order.id?<><span className="loading-spinner" aria-hidden="true"/> Saving…</>:'Reject'}</button></div></div>{order.status==='approved'&&(editingPackageId===order.id||!order.tracking_id||!order.package_weight)?<div className="package-details"><label className="package-field"><span>Tracking ID</span><input maxLength={100} placeholder="Enter courier tracking ID" value={packageDrafts[order.id]?.trackingId ?? order.tracking_id ?? ''} onChange={event=>setPackageDrafts(current=>({...current,[order.id]:{trackingId:event.target.value,weight:current[order.id]?.weight ?? (order.package_weight ? String(order.package_weight) : '')}}))}/></label><label className="package-field"><span>Package weight (g)</span><input type="text" inputMode="numeric" pattern="[0-9]*" maxLength={6} placeholder="Weight in grams" value={packageDrafts[order.id]?.weight ?? (order.package_weight ? String(order.package_weight) : '')} onChange={event=>setPackageDrafts(current=>({...current,[order.id]:{trackingId:current[order.id]?.trackingId ?? order.tracking_id ?? '',weight:event.target.value.replace(/[^0-9]/g,'')}}))}/></label><button type="button" className="refresh-button save-package-button" disabled={updatingOrder===order.id} onClick={()=>void savePackageDetails(order,packageDrafts[order.id] ?? {trackingId:order.tracking_id ?? '',weight:order.package_weight ? String(order.package_weight) : ''})}>{updatingOrder===order.id?<><span className="loading-spinner" aria-hidden="true"/> Saving…</>:'Save package details'}</button></div>:order.status==='approved'?<div className="package-summary"><div><span>Tracking ID</span><strong>{order.tracking_id}</strong></div><div><span>Package weight</span><strong>{Number(order.package_weight).toLocaleString('en-IN')} g</strong></div><button className="edit-package-button" aria-label={`Edit tracking and package weight for order ${order.id}`} title="Edit package details" onClick={()=>setEditingPackageId(order.id)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m16 4 4 4M3 21l4.5-1 11-11a2.12 2.12 0 0 0-3-3l-11 11L3 21Z"/></svg></button></div>:null}<div className="order-images"><div><strong>Saree photos <span>{order.saree_photos.length}</span></strong><div className="thumbnail-row">{order.saree_photos.map((url,index)=><button type="button" className="image-preview-trigger" key={url} aria-label={`Preview saree photo ${index+1}`} onClick={()=>setPreviewImage({url,alt:`Saree photo ${index+1}`})}><img src={url} alt={`Saree ${index+1}`}/></button>)}</div></div><button type="button" className="payment-link" onClick={()=>setPreviewImage({url:order.payment_screenshot,alt:`Payment screenshot for ${order.receiver_name}`})}><Icon name="image" size={16}/> View payment screenshot</button></div></article>)}</div>}{orderStatusConfirmation && <div className="confirm-backdrop" role="presentation" onClick={event=>{if(event.target===event.currentTarget)setOrderStatusConfirmation(null)}}><section className="confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="status-dialog-title" aria-describedby="status-dialog-description"><span className={`confirm-icon ${orderStatusConfirmation.status==='approved'?'confirm-icon-approve':''}`} aria-hidden="true">{orderStatusConfirmation.status==='approved'?'✓':'!'}</span><h2 id="status-dialog-title">{orderStatusConfirmation.status==='approved'?'Approve this order?':'Reject this approved order?'}</h2><p id="status-dialog-description">Order <strong>#{String(orderStatusConfirmation.order.id).padStart(4,'0')} · {orderStatusConfirmation.order.receiver_name}</strong>. {orderStatusConfirmation.status==='approved'?'Have you checked the payment details in the uploaded screenshot?':'Rejecting this order will remove it from the approved orders list.'}</p><div className="confirm-actions"><button type="button" className="confirm-cancel" onClick={()=>setOrderStatusConfirmation(null)}>{orderStatusConfirmation.status==='approved'?'Review payment':'Keep approved'}</button><button type="button" className={orderStatusConfirmation.status==='approved'?'confirm-reject confirm-approve':'confirm-reject'} disabled={updatingOrder===orderStatusConfirmation.order.id} onClick={()=>{const {order,status}=orderStatusConfirmation;setOrderStatusConfirmation(null);void updateOrderStatus(order.id,status)}}>{updatingOrder===orderStatusConfirmation.order.id?<><span className="loading-spinner" aria-hidden="true"/> Saving…</>:orderStatusConfirmation.status==='approved'?'Yes, approve order':'Reject order'}</button></div></section></div>}{previewImage && <div className="image-preview-backdrop" role="presentation" onClick={event=>{if(event.target===event.currentTarget)setPreviewImage(null)}}><section className="image-preview-modal" role="dialog" aria-modal="true" aria-label={previewImage.alt}><button type="button" className="image-preview-close" aria-label="Close image preview" onClick={()=>setPreviewImage(null)}>×</button><img src={previewImage.url} alt={previewImage.alt}/></section></div>}<div className="print-sheet" aria-hidden="true" ref={printSheet}>{Array.from({length: Math.ceil(approvedOrders.length / 2)}, (_, pageIndex) => <div className={`print-page ${approvedOrders.slice(pageIndex * 2, pageIndex * 2 + 2).length === 1 ? 'print-page-single' : ''}`} key={pageIndex}>{approvedOrders.slice(pageIndex * 2, pageIndex * 2 + 2).map(order => <article className="address-label" key={order.id}><div className="label-recipient"><strong>To,</strong><p>Name: {order.receiver_name}</p><p>Address: {order.receiver_address}, {order.receiver_city}, {order.receiver_state}</p><p>Pincode: {order.receiver_pin}</p><p>PhoneNumber: {order.receiver_mobile}</p></div><div className="label-footer"><strong className="footer-id">C.ID-1596685081</strong><strong className="footer-brand-name">VANI COLLECTIONS</strong><p>H.No.:2-1-482/6/5, Sri Chaitanya<br/>School Backside, 2nd Line,<br/>Guttamallaram, Manuguru-507 117</p><p>Cell : 9494730968 (WhatsApp)</p></div></article>)}</div>)}</div></section>}
      </main>}
    </div>
  )
}

export default App

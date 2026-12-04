import type { Workbook } from 'exceljs'
import type { Pass, TodayPaymentItem, WalkIn, Lang } from '@/types'
import { formatDateShort, formatPlate } from '@/lib/utils'

export interface ReportExportData {
  siteName: string
  rangeLabel: string
  reportType?: 'passes' | 'payments'
  passes: Pass[]
  walkins: WalkIn[]
  payments?: TodayPaymentItem[]
  cashTotal?: number
  onlineTotal?: number
  totalRevenue: number
  totalEntries: number
  lang?: Lang
}

const loadSpreadsheet = () => import('exceljs')
const loadPdf = async () => {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  return { jsPDF, autoTable }
}

function csvCell(value: string | number): string {
  const raw = String(value ?? '')
  const safe = /^[\s]*[=+\-@]/.test(raw) ? `'${raw}` : raw
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

function addSheet(workbook: Workbook, name: string, headers: string[], rows: (string | number)[][]): void {
  const sheet = workbook.addWorksheet(name)
  sheet.addRow(headers)
  sheet.getRow(1).font = { bold: true }
  if (rows.length > 0) sheet.addRows(rows)
  else sheet.addRow(['No data'])
  sheet.columns.forEach((column) => {
    column.width = 24
  })
}

async function downloadWorkbook(workbook: Workbook, filename: string): Promise<void> {
  const buffer = await workbook.xlsx.writeBuffer()
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`
  link.click()
  URL.revokeObjectURL(url)
}

function toTitleCase(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

function formatPayMode(mode?: string): string {
  const clean = (mode ?? 'cash').trim().toLowerCase()
  if (clean === 'upi') return 'UPI'
  return toTitleCase(clean)
}

export function exportCsvReport(data: ReportExportData, filename: string) {
  let headers: string[]
  let rows: (string | number)[][]

  if (data.reportType === 'payments' && data.payments) {
    headers = ['Customer', 'Phone', 'Vehicle', 'Type', 'Payment Mode', 'Amount (INR)', 'Collected By', 'Date & Time']
    rows = data.payments.map((item) => [
      item.customerName,
      item.phone,
      item.vehicle ? formatPlate(item.vehicle) : '—',
      item.kind,
      item.paymentMode.toUpperCase(),
      item.amount,
      item.collectedBy ? (item.collectedByUsername ? `${item.collectedBy} (@${item.collectedByUsername})` : item.collectedBy) : 'Staff / Admin',
      new Date(item.at).toLocaleString('en-IN'),
    ])
  } else {
    headers = ['Name', 'Phone', 'Vehicle', 'Plan', 'Start Date', 'End Date', 'Amount (INR)', 'Payment Mode', 'Collected By', 'Token']
    rows = data.passes.map((pass) => [
      pass.name,
      pass.phone,
      formatPlate(pass.vehicle),
      pass.plan,
      formatDateShort(pass.startDate, 'en'),
      formatDateShort(pass.endDate, 'en'),
      pass.amount,
      (pass.paymentMode ?? 'cash').toUpperCase(),
      pass.collectedBy ?? 'Admin',
      pass.token,
    ])
  }

  const csvContent = [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')
  const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename.endsWith('.csv') ? filename : `${filename}.csv`
  link.click()
  URL.revokeObjectURL(url)
}

export async function exportExcelReport(data: ReportExportData, filename: string) {
  const ExcelJS = await loadSpreadsheet()
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'ParkPro'
  workbook.created = new Date()

  if (data.reportType === 'payments' && data.payments) {
    addSheet(
      workbook,
      'Payments',
      ['Customer', 'Phone', 'Vehicle', 'Type', 'Payment Mode', 'Amount (₹)', 'Collected By', 'Date & Time'],
      data.payments.map((item) => [
        item.customerName,
        item.phone,
        item.vehicle ? formatPlate(item.vehicle) : '—',
        item.kind.toUpperCase(),
        item.paymentMode.toUpperCase(),
        item.amount,
        item.collectedBy
          ? item.collectedByUsername
            ? `${item.collectedBy} (@${item.collectedByUsername})`
            : item.collectedBy
          : 'Staff / Admin',
        new Date(item.at).toLocaleString('en-IN'),
      ]),
    )
  }

  // Sheet: Passes
  addSheet(
    workbook,
    'Passes',
    ['Pass ID', 'Token', 'Name', 'Phone', 'Vehicle', 'Vehicle Type', 'Plan', 'Start Date', 'End Date', 'Payment Mode', 'Collected By', 'Amount (₹)'],
    data.passes.map((pass) => [
      pass.id,
      pass.token,
      toTitleCase(pass.name),
      pass.phone,
      formatPlate(pass.vehicle),
      pass.vehicleType.toLowerCase() === 'ev' ? 'EV' : toTitleCase(pass.vehicleType),
      toTitleCase(pass.plan),
      formatDateShort(pass.startDate, 'en'),
      formatDateShort(pass.endDate, 'en'),
      formatPayMode(pass.paymentMode),
      toTitleCase(pass.collectedBy ?? 'Admin'),
      pass.amount,
    ]),
  )

  // Sheet: Walk-ins
  addSheet(
    workbook,
    'Walk-ins',
    ['Entry ID', 'Name', 'Phone', 'Vehicle', 'Vehicle Type', 'Payment Mode', 'Collected By', 'Amount (₹)', 'Date & Time'],
    data.walkins.map((w) => [
      w.id,
      toTitleCase(w.name),
      w.phone,
      w.vehicle ? formatPlate(w.vehicle) : '—',
      w.vehicleType.toLowerCase() === 'ev' ? 'EV' : toTitleCase(w.vehicleType),
      formatPayMode(w.paymentMode),
      toTitleCase(w.collectedBy ?? 'Staff'),
      w.amount,
      new Date(w.at).toLocaleString('en-IN'),
    ]),
  )

  // Sheet: Summary
  addSheet(
    workbook,
    'Summary',
    ['Parameter', 'Value'],
    [
      ['Site Name', data.siteName],
      ['Report Type', data.reportType === 'payments' ? 'Payment Reports' : 'Pass Reports'],
      ['Report Period', data.rangeLabel],
      ['Export Date', new Date().toLocaleString('en-IN')],
      ['Total Passes Sold', data.passes.length],
      ['Total Walk-in Entries', data.walkins.length],
      ['Total Recorded Entries', data.totalEntries],
      ['Cash Collected (₹)', data.cashTotal ?? 0],
      ['Online (UPI/Card) Collected (₹)', data.onlineTotal ?? 0],
      ['Total Revenue (₹)', data.totalRevenue],
    ],
  )

  await downloadWorkbook(workbook, filename)
}

export async function exportPdfReport(data: ReportExportData, filename: string) {
  const { jsPDF, autoTable } = await loadPdf()
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'a4',
  })

  const primaryColor = [11, 31, 58] // #0B1F3A
  const accentColor = [255, 180, 0] // #FFB400

  // Header Banner
  doc.setFillColor(primaryColor[0], primaryColor[1], primaryColor[2])
  doc.rect(0, 0, doc.internal.pageSize.getWidth(), 75, 'F')
  doc.setFillColor(accentColor[0], accentColor[1], accentColor[2])
  doc.rect(0, 75, doc.internal.pageSize.getWidth(), 3, 'F')

  doc.setTextColor(255, 255, 255)
  doc.setFontSize(20)
  doc.setFont('helvetica', 'bold')
  doc.text('ParkPro — Parking Report', 40, 36)

  doc.setFontSize(10)
  doc.setFont('helvetica', 'normal')
  doc.setTextColor(217, 228, 242)
  doc.text(`${data.siteName} · ${data.rangeLabel}`, 40, 54)

  const dateStr = `Exported: ${new Date().toLocaleDateString('en-IN')}`
  doc.text(dateStr, doc.internal.pageSize.getWidth() - 40 - doc.getTextWidth(dateStr), 54)

  // Summary Metrics Bar
  let y = 95
  doc.setFillColor(245, 247, 250)
  doc.roundedRect(40, y, doc.internal.pageSize.getWidth() - 80, 50, 6, 6, 'F')

  doc.setFontSize(9)
  doc.setFont('helvetica', 'bold')
  doc.setTextColor(100, 116, 139)
  if (data.reportType === 'payments') {
    doc.text('TOTAL COLLECTED', 56, y + 20)
    doc.text('CASH', 210, y + 20)
    doc.text('ONLINE (UPI)', 350, y + 20)
    doc.setFontSize(14)
    doc.setTextColor(11, 31, 58)
    doc.text(`${data.totalRevenue.toLocaleString('en-IN')}`, 56, y + 38)
    doc.text(`${(data.cashTotal ?? 0).toLocaleString('en-IN')}`, 210, y + 38)
    doc.text(`${(data.onlineTotal ?? 0).toLocaleString('en-IN')}`, 350, y + 38)
  } else {
    doc.text('TOTAL REVENUE', 56, y + 20)
    doc.text('PASSES SOLD', 210, y + 20)
    doc.text('WALK-IN ENTRIES', 350, y + 20)
    doc.setFontSize(14)
    doc.setTextColor(11, 31, 58)
    doc.text(`${data.totalRevenue.toLocaleString('en-IN')}`, 56, y + 38)
    doc.text(String(data.passes.length), 210, y + 38)
    doc.text(String(data.walkins.length), 350, y + 38)
  }

  y += 70

  if (data.reportType === 'payments' && data.payments) {
    doc.setFontSize(13)
    doc.setFont('helvetica', 'bold')
    doc.setTextColor(11, 31, 58)
    doc.text('Payments List', 40, y)

    const payTableData = data.payments.map((item) => [
      item.customerName,
      item.vehicle ? formatPlate(item.vehicle) : item.phone,
      item.kind.toUpperCase(),
      item.paymentMode.toUpperCase(),
      item.collectedBy ?? 'Staff / Admin',
      `${item.amount.toLocaleString('en-IN')}`,
    ])

    autoTable(doc, {
      startY: y + 8,
      margin: { left: 40, right: 40 },
      head: [['Customer', 'Vehicle / Phone', 'Type', 'Mode', 'Collected By', 'Amount']],
      body: payTableData.length > 0 ? payTableData : [['No payments in selected filter', '', '', '', '', '']],
      theme: 'grid',
      headStyles: {
        fillColor: [11, 31, 58],
        textColor: [255, 255, 255],
        fontSize: 9,
        fontStyle: 'bold',
        halign: 'left',
      },
      bodyStyles: {
        fontSize: 8.5,
        textColor: [30, 41, 59],
        cellPadding: 5,
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252],
      },
      columnStyles: {
        5: { halign: 'right' },
      },
    })
  } else {
    // Passes Table
    doc.setFontSize(13)
    doc.setFont('helvetica', 'bold')
    doc.setTextColor(11, 31, 58)
    doc.text('Passes List', 40, y)

    const passTableData = data.passes.map((pass) => [
      pass.name,
      pass.phone,
      formatPlate(pass.vehicle),
      pass.plan.toUpperCase(),
      `${formatDateShort(pass.startDate, 'en')} – ${formatDateShort(pass.endDate, 'en')}`,
      `${pass.amount.toLocaleString('en-IN')}`,
    ])

    autoTable(doc, {
      startY: y + 8,
      margin: { left: 40, right: 40 },
      head: [['Name', 'Phone', 'Vehicle', 'Plan', 'Validity', 'Amount']],
      body: passTableData.length > 0 ? passTableData : [['No passes in selected period', '', '', '', '', '']],
      theme: 'grid',
      headStyles: {
        fillColor: [11, 31, 58],
        textColor: [255, 255, 255],
        fontSize: 9,
        fontStyle: 'bold',
        halign: 'left',
      },
      bodyStyles: {
        fontSize: 8.5,
        textColor: [30, 41, 59],
        cellPadding: 5,
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252],
      },
      columnStyles: {
        5: { halign: 'right' },
      },
    })
  }

  // Footer on each page
  const pageCount = (doc.internal as unknown as { getNumberOfPages: () => number }).getNumberOfPages()
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i)
    doc.setFontSize(8)
    doc.setTextColor(148, 163, 184)
    const footerText = `Page ${i} of ${pageCount} · Generated by ParkPro Smart Parking Management`
    doc.text(footerText, 40, doc.internal.pageSize.getHeight() - 20)
  }

  const targetName = filename.endsWith('.pdf') ? filename : `${filename}.pdf`
  doc.save(targetName)
}

export async function exportPassesList(
  passes: Pass[],
  siteName: string,
  format: 'excel' | 'pdf' | 'csv',
  filename = 'parkpro-passes'
) {
  if (format === 'excel') {
    const ExcelJS = await loadSpreadsheet()
    const workbook = new ExcelJS.Workbook()
    workbook.creator = 'ParkPro'
    workbook.created = new Date()
    addSheet(
      workbook,
      'Passes',
      ['Token', 'Name', 'Company', 'Phone', 'Vehicle', 'Vehicle Type', 'Plan', 'Start Date', 'End Date', 'Amount (₹)', 'Created'],
      passes.map((p) => [
        p.token,
        p.name,
        p.companyName || '-',
        p.phone,
        formatPlate(p.vehicle),
        p.vehicleType.toUpperCase(),
        p.plan.toUpperCase(),
        formatDateShort(p.startDate, 'en'),
        formatDateShort(p.endDate, 'en'),
        p.amount,
        new Date(p.createdAt).toLocaleDateString('en-IN'),
      ]),
    )
    await downloadWorkbook(workbook, filename)
  } else if (format === 'pdf') {
    const { jsPDF, autoTable } = await loadPdf()
    const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' })
    doc.setFillColor(11, 31, 58)
    doc.rect(0, 0, doc.internal.pageSize.getWidth(), 65, 'F')
    doc.setFillColor(255, 180, 0)
    doc.rect(0, 65, doc.internal.pageSize.getWidth(), 3, 'F')
    doc.setTextColor(255, 255, 255)
    doc.setFontSize(18)
    doc.setFont('helvetica', 'bold')
    doc.text('ParkPro — Passes Directory', 40, 34)
    doc.setFontSize(10)
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(217, 228, 242)
    doc.text(`${siteName} · Total: ${passes.length} passes`, 40, 50)

    const tableData = passes.map((p) => [
      p.token,
      p.name,
      p.companyName || '-',
      p.phone,
      formatPlate(p.vehicle),
      p.plan.toUpperCase(),
      `${formatDateShort(p.startDate, 'en')} – ${formatDateShort(p.endDate, 'en')}`,
      `${p.amount.toLocaleString('en-IN')}`,
    ])

    autoTable(doc, {
      startY: 85,
      margin: { left: 40, right: 40 },
      head: [['Token', 'Name', 'Company', 'Phone', 'Vehicle', 'Plan', 'Validity', 'Amount']],
      body: tableData.length > 0 ? tableData : [['No passes available', '', '', '', '', '', '', '']],
      theme: 'grid',
      headStyles: {
        fillColor: [11, 31, 58],
        textColor: [255, 255, 255],
        fontSize: 8.5,
        fontStyle: 'bold',
      },
      bodyStyles: { fontSize: 8, textColor: [30, 41, 59], cellPadding: 4.5 },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      columnStyles: { 7: { halign: 'right' } },
    })

    const pageCount = (doc.internal as unknown as { getNumberOfPages: () => number }).getNumberOfPages()
    for (let i = 1; i <= pageCount; i++) {
      doc.setPage(i)
      doc.setFontSize(8)
      doc.setTextColor(148, 163, 184)
      doc.text(`Page ${i} of ${pageCount} · ${siteName}`, 40, doc.internal.pageSize.getHeight() - 20)
    }
    doc.save(`${filename}.pdf`)
  } else {
    const headers = ['Token', 'Name', 'Company', 'Phone', 'Vehicle', 'Plan', 'Start Date', 'End Date', 'Amount (INR)']
    const rows = passes.map((p) => [
      p.token,
      p.name,
      p.companyName || '-',
      p.phone,
      formatPlate(p.vehicle),
      p.plan,
      formatDateShort(p.startDate, 'en'),
      formatDateShort(p.endDate, 'en'),
      p.amount,
    ])
    const csvContent = [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')
    const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${filename}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }
}

export async function exportPendingPayments(
  passes: Pass[],
  siteName: string,
  format: 'excel' | 'pdf' | 'csv',
  filename = 'parkpro-pending-dues',
) {
  const getPaid = (p: Pass) => p.paidAmount ?? p.amount
  const getDue = (p: Pass) => Math.max(0, p.amount - getPaid(p))
  const totalDue = passes.reduce((sum, p) => sum + getDue(p), 0)

  if (format === 'excel') {
    const ExcelJS = await loadSpreadsheet()
    const workbook = new ExcelJS.Workbook()
    workbook.creator = 'ParkPro'
    workbook.created = new Date()
    const rows: (string | number)[][] = passes.map((p) => [
      p.token,
      p.name,
      p.companyName || '-',
      p.phone,
      formatPlate(p.vehicle),
      p.vehicleType.toUpperCase(),
      p.plan.toUpperCase(),
      formatDateShort(p.startDate, 'en'),
      formatDateShort(p.endDate, 'en'),
      p.amount,
      getPaid(p),
      getDue(p),
      (p.paymentStatus ?? 'pending').toUpperCase(),
    ])
    rows.push(['', 'TOTAL PENDING', '', '', '', '', '', '', '', '', '', totalDue, ''])
    addSheet(
      workbook,
      'Pending Dues',
      ['Token', 'Name', 'Company', 'Phone', 'Vehicle', 'Vehicle Type', 'Plan', 'Start Date', 'End Date', 'Total (₹)', 'Paid (₹)', 'Due (₹)', 'Status'],
      rows,
    )
    await downloadWorkbook(workbook, filename)
  } else if (format === 'pdf') {
    const { jsPDF, autoTable } = await loadPdf()
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' })
    doc.setFillColor(11, 31, 58)
    doc.rect(0, 0, doc.internal.pageSize.getWidth(), 65, 'F')
    doc.setFillColor(245, 158, 11)
    doc.rect(0, 65, doc.internal.pageSize.getWidth(), 3, 'F')
    doc.setTextColor(255, 255, 255)
    doc.setFontSize(18)
    doc.setFont('helvetica', 'bold')
    doc.text('ParkPro — Pending Dues Report', 40, 34)
    doc.setFontSize(10)
    doc.setFont('helvetica', 'normal')
    doc.setTextColor(217, 228, 242)
    doc.text(`${siteName} · ${passes.length} pending passes · Total Due: Rs. ${totalDue.toLocaleString('en-IN')}`, 40, 50)

    const tableData = passes.map((p) => [
      p.token,
      p.name,
      p.companyName || '-',
      p.phone,
      formatPlate(p.vehicle),
      p.plan.toUpperCase(),
      `${formatDateShort(p.startDate, 'en')} - ${formatDateShort(p.endDate, 'en')}`,
      `Rs. ${p.amount.toLocaleString('en-IN')}`,
      `Rs. ${getPaid(p).toLocaleString('en-IN')}`,
      `Rs. ${getDue(p).toLocaleString('en-IN')}`,
      (p.paymentStatus ?? 'pending').toUpperCase(),
    ])

    autoTable(doc, {
      startY: 85,
      margin: { left: 40, right: 40 },
      head: [['Token', 'Name', 'Company', 'Phone', 'Vehicle', 'Plan', 'Validity', 'Total', 'Paid', 'Due', 'Status']],
      body: tableData.length > 0 ? tableData : [['No pending dues', '', '', '', '', '', '', '', '', '', '']],
      theme: 'grid',
      headStyles: {
        fillColor: [11, 31, 58],
        textColor: [255, 255, 255],
        fontSize: 8.5,
        fontStyle: 'bold',
      },
      bodyStyles: { fontSize: 8, textColor: [30, 41, 59], cellPadding: 4.5 },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      columnStyles: { 7: { halign: 'right' }, 8: { halign: 'right' }, 9: { halign: 'right', fontStyle: 'bold' } },
    })

    const pageCount = (doc.internal as unknown as { getNumberOfPages: () => number }).getNumberOfPages()
    for (let i = 1; i <= pageCount; i++) {
      doc.setPage(i)
      doc.setFontSize(8)
      doc.setTextColor(148, 163, 184)
      doc.text(`Page ${i} of ${pageCount} · ${siteName}`, 40, doc.internal.pageSize.getHeight() - 20)
    }
    doc.save(`${filename}.pdf`)
  } else {
    const headers = ['Token', 'Name', 'Company', 'Phone', 'Vehicle', 'Plan', 'Start Date', 'End Date', 'Total (INR)', 'Paid (INR)', 'Due (INR)', 'Status']
    const rows = passes.map((p) => [
      p.token,
      p.name,
      p.companyName || '-',
      p.phone,
      formatPlate(p.vehicle),
      p.plan,
      formatDateShort(p.startDate, 'en'),
      formatDateShort(p.endDate, 'en'),
      p.amount,
      getPaid(p),
      getDue(p),
      p.paymentStatus ?? 'pending',
    ])
    const csvContent = [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')
    const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${filename}.csv`
    link.click()
    URL.revokeObjectURL(url)
  }
}

import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
  sanitizeFilename,
  buildStampedFilename,
  escapeCsvCell,
  buildCsvContent,
  sanitizeSheetName,
  buildWorkbookSheets,
  buildPDFDocument,
  normalizeTextForPDF,
  ReportExportPayload,
} from '../src/utils/reportExport';

test('sanitizeFilename and buildStampedFilename generate clean stamped names', () => {
  assert.equal(sanitizeFilename('  My Chapter / Report (2026)  '), 'My_Chapter_Report_2026');
  assert.equal(sanitizeFilename('___', 'fallback_name'), 'fallback_name');

  const csvName = buildStampedFilename('Thank You Slips (Given)', 'csv');
  assert.match(csvName, /^Thank_You_Slips_Given_\d{4}-\d{2}-\d{2}\.csv$/);

  const xlsxName = buildStampedFilename('members_directory_2026-12-18', 'xlsx');
  assert.equal(xlsxName, 'members_directory_2026-12-18.xlsx');
});

test('escapeCsvCell handles commas, quotes, newlines, negative numbers, and formula prefixes', () => {
  assert.equal(escapeCsvCell('Hello, World'), '"Hello, World"');
  assert.equal(escapeCsvCell('Quote "inside" cell'), '"Quote ""inside"" cell"');
  assert.equal(escapeCsvCell('Line 1\nLine 2'), '"Line 1\nLine 2"');
  assert.equal(escapeCsvCell(-500), '-500');
  assert.equal(escapeCsvCell('-250'), '-250');
  assert.equal(escapeCsvCell('+919876543210'), '+919876543210');
  assert.equal(escapeCsvCell('=SUM(A1:A10)'), "'=SUM(A1:A10)");
  assert.equal(escapeCsvCell('@cmd'), "'@cmd");
});

test('normalizeTextForPDF converts Rupee symbols and arrows to Helvetica-safe text', () => {
  assert.equal(normalizeTextForPDF('₹1,25,000'), 'Rs. 1,25,000');
  assert.equal(normalizeTextForPDF('₹ 500 — Paid • Verified → Ok'), 'Rs. 500 - Paid | Verified -> Ok');
});

test('buildCsvContent includes UTF-8 BOM, filters, summary, multiple sections, and all large dataset rows', () => {
  const largeRows = Array.from({ length: 350 }, (_, idx) => ({
    id: `REF-${idx + 1}`,
    member: `Member ${idx + 1}, Corp`,
    amount: (idx + 1) * 1000,
    notes: idx % 2 === 0 ? 'Urgent "VIP"\nFollow-up' : 'Standard',
  }));

  const payload: ReportExportPayload = {
    fileName: 'large_referrals_report',
    title: 'All Referral Report',
    subtitle: 'Complete Filtered Network Export',
    generatedBy: 'Master Admin',
    filters: [
      { label: 'Chapter', value: 'SSK Pune' },
      { label: 'Date Range', value: '2026-01-01 to 2026-12-31' },
    ],
    summary: [
      { label: 'Total Referrals', value: 350 },
      { label: 'Total Business Value', value: '₹6,14,25,000' },
    ],
    sections: [
      {
        title: 'Referral Records',
        columns: [
          { header: 'Referral ID', key: 'id' },
          { header: 'Member', key: 'member' },
          { header: 'Amount (INR)', key: 'amount', align: 'right' },
          { header: 'Notes', key: 'notes' },
        ],
        rows: largeRows,
      },
      {
        title: 'Empty Follow-up Section',
        columns: [
          { header: 'Item', key: 'item' },
        ],
        rows: [],
        emptyMessage: 'No pending follow-ups',
      },
    ],
  };

  const csv = buildCsvContent(payload);
  assert.ok(csv.startsWith('\uFEFF'), 'CSV must start with UTF-8 BOM');
  assert.ok(csv.includes('All Referral Report'));
  assert.ok(csv.includes('Chapter,SSK Pune'));
  assert.ok(csv.includes('Total Referrals,350'));
  assert.ok(csv.includes('REF-1,"Member 1, Corp",1000'));
  assert.ok(csv.includes('REF-350,"Member 350, Corp",350000'));
  assert.ok(csv.includes('No pending follow-ups'));
});

test('sanitizeSheetName and buildWorkbookSheets preserve valid <=31-char unique names and full row counts', () => {
  const used = new Set<string>();
  const s1 = sanitizeSheetName('Very Long Section Title: Part [1]/2026', used, 0);
  const s2 = sanitizeSheetName('Very Long Section Title: Part [1]/2026', used, 1);
  assert.ok(s1.length <= 31);
  assert.ok(s2.length <= 31);
  assert.notEqual(s1.toLowerCase(), s2.toLowerCase());
  assert.equal(/[\\/?*\[\]:]/.test(s1), false);

  const largeRows = Array.from({ length: 500 }, (_, i) => ({
    name: `Member ${i + 1}`,
    chapter: 'SSK Mumbai',
    score: 80 + (i % 20),
    value: `₹${((i + 1) * 500).toLocaleString('en-IN')}`,
  }));

  const payload: ReportExportPayload = {
    fileName: 'chapter_performance_workbook',
    title: 'Entire Chapter Performance',
    filters: [{ label: 'Month', value: 'December 2026' }],
    summary: [{ label: 'Members', value: 500 }],
    sections: [
      {
        title: 'Chapter Members Summary Breakdown',
        columns: [
          { header: 'Member Name', key: 'name' },
          { header: 'Chapter', key: 'chapter' },
          { header: 'Score', key: 'score', align: 'right' },
          { header: 'Business Value', key: 'value', align: 'right' },
        ],
        rows: largeRows,
      },
    ],
  };

  const sheets = buildWorkbookSheets(payload);
  assert.equal(sheets.length, 1);
  assert.ok(sheets[0].sheetName.length <= 31);
  assert.equal(sheets[0].colWidths.length, 4);

  // Build real XLSX workbook in memory to ensure SheetJS serializes cleanly
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(sheets[0].rows);
  ws['!cols'] = sheets[0].colWidths.map((wch) => ({ wch }));
  XLSX.utils.book_append_sheet(wb, ws, sheets[0].sheetName);
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  assert.ok(buffer.byteLength > 1000);

  // Read back and check first and last row
  const parsedWb = XLSX.read(buffer, { type: 'buffer' });
  const parsedRows = XLSX.utils.sheet_to_json<any[]>(parsedWb.Sheets[sheets[0].sheetName], { header: 1 });
  const flatText = parsedRows.map((r) => r.join('|')).join('\n');
  assert.ok(flatText.includes('Applied Filters'));
  assert.ok(flatText.includes('Member 1|SSK Mumbai|80'));
  assert.ok(flatText.includes('Member 500|SSK Mumbai|99'));
});

test('buildPDFDocument produces multi-page PDF with page numbers for large attendance datasets', () => {
  const attendanceRows = Array.from({ length: 120 }, (_, i) => ({
    memberName: `Member ${i + 1}`,
    companyName: `Company ${i + 1} Pvt Ltd`,
    businessCategory: 'Consulting',
    chapterName: 'Malleshwaram Chapter',
    meetingDate: '18 Dec 2026',
    status: i % 5 === 0 ? 'Absent' : 'Present',
    amount: `₹${(i % 2 === 0 ? 500 : 0).toLocaleString('en-IN')}`,
  }));

  const doc = buildPDFDocument({
    title: 'Attendance Report - Malleshwaram Chapter',
    subtitle: 'Complete Chapter Attendance Records',
    generatedBy: 'Tester',
    orientation: 'landscape',
    filters: [{ label: 'Date Range', value: '01 Dec 2026 to 31 Dec 2026' }],
    summary: [{ label: 'Total Records', value: attendanceRows.length }],
    sections: [
      {
        title: 'Complete Attendance List',
        columns: [
          { key: 'memberName', header: 'Member Name' },
          { key: 'companyName', header: 'Company Name' },
          { key: 'businessCategory', header: 'Business Category' },
          { key: 'chapterName', header: 'Chapter Name' },
          { key: 'meetingDate', header: 'Meeting Date' },
          { key: 'status', header: 'Status', align: 'center' },
          { key: 'amount', header: 'Amount', align: 'right' },
        ],
        rows: attendanceRows,
      },
    ],
  });

  const totalPages = doc.getNumberOfPages();
  assert.ok(totalPages >= 3, `Expected multi-page PDF (>= 3 pages), got ${totalPages}`);
  const pdfOutput = doc.output('arraybuffer');
  assert.ok(pdfOutput.byteLength > 3000);
});

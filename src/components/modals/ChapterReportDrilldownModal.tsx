import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Calendar,
  ChevronLeft,
  ChevronRight,
  FileText,
  IndianRupee,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { Modal } from '../Modal';
import { ReportExportMenu } from '../ReportExportMenu';
import { ReportExportPayload } from '../../utils/reportExport';
import {
  ChapterDrilldownCategoryKey,
  ChapterDrilldownDataset,
  filterAndPaginateDrilldownRecords,
} from '../../utils/chapterReportDrilldown';
import { cn } from '../../lib/utils';

interface ChapterReportDrilldownModalProps {
  isOpen: boolean;
  onClose: () => void;
  dataset: ChapterDrilldownDataset | null;
  onSelectCategory: (category: ChapterDrilldownCategoryKey) => void;
  activeDateLabel?: string;
}

const PAGE_SIZE = 12;

function getStatusBadgeClass(status: string): string {
  const s = String(status || '').toUpperCase().trim();
  if (
    s === 'ACTIVE' ||
    s === 'COMPLETED' ||
    s === 'CONVERTED' ||
    s === 'CLOSED' ||
    s === 'PRESENT' ||
    s === 'ATTENDED' ||
    s === 'OFFLINE COMPLETED'
  ) {
    return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30';
  }
  if (
    s === 'SCHEDULED' ||
    s === 'PENDING' ||
    s === 'CONTACTED' ||
    s === 'IN PROGRESS' ||
    s === 'IN_PROGRESS' ||
    s === 'NEW'
  ) {
    return 'bg-amber-500/15 text-amber-400 border-amber-500/30';
  }
  if (
    s.includes('INACTIVE') ||
    s.includes('EXPIRED') ||
    s === 'ABSENT' ||
    s === 'NOT_CONVERTED' ||
    s === 'REJECTED' ||
    s === 'CANCELLED'
  ) {
    return 'bg-red-500/15 text-red-400 border-red-500/30';
  }
  return 'bg-blue-500/15 text-blue-400 border-blue-500/30';
}

function formatINR(amount: number | null | undefined): string {
  const num = Number(amount || 0);
  if (!Number.isFinite(num)) return '₹0';
  return `₹${Math.round(num).toLocaleString('en-IN')}`;
}

export function ChapterReportDrilldownModal({
  isOpen,
  onClose,
  dataset,
  onSelectCategory,
  activeDateLabel = 'All Time',
}: ChapterReportDrilldownModalProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [currentPage, setCurrentPage] = useState(1);

  useEffect(() => {
    if (isOpen) {
      setSearchQuery('');
      setStartDate('');
      setEndDate('');
      setCurrentPage(1);
    }
  }, [isOpen, dataset?.key]);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, startDate, endDate]);

  const {
    filtered,
    paginated,
    totalCount,
    filteredTotalAmount,
    totalPages,
    currentPage: safePage,
    startIndex,
    endIndex,
  } = useMemo(
    () =>
      filterAndPaginateDrilldownRecords(dataset?.records || [], {
        searchQuery,
        startDate,
        endDate,
        page: currentPage,
        pageSize: PAGE_SIZE,
      }),
    [dataset?.records, searchQuery, startDate, endDate, currentPage]
  );

  if (!dataset) return null;

  const hasLocalFilter = Boolean(searchQuery.trim() || startDate || endDate);

  const handleReset = () => {
    setSearchQuery('');
    setStartDate('');
    setEndDate('');
    setCurrentPage(1);
  };

  const buildExportPayload = (): ReportExportPayload => {
    const columns: Array<{
      key: string;
      header: string;
      align?: 'left' | 'center' | 'right';
    }> = [
      { key: 'memberName', header: dataset.memberColumnLabel },
      { key: 'companyName', header: 'Company Name' },
      { key: 'businessCategory', header: 'Business Category' },
      { key: 'chapterName', header: 'Chapter Name' },
      { key: 'details', header: dataset.detailsColumnLabel },
      { key: 'dateStr', header: 'Date' },
      { key: 'status', header: 'Status', align: 'center' },
    ];
    if (dataset.showAmountColumn) {
      columns.push({ key: 'amount', header: 'Amount (INR)', align: 'right' });
    }

    const summary: Array<{ label: string; value: string | number }> = [
      { label: 'Card Total Records', value: dataset.totalCount },
      { label: 'Matching Records Shown', value: totalCount },
    ];
    if (dataset.showTotalAmount && dataset.totalAmount !== null) {
      summary.push({
        label: hasLocalFilter ? 'Filtered Total Amount' : 'Calculated Total Amount',
        value: formatINR(hasLocalFilter ? filteredTotalAmount : dataset.totalAmount),
      });
    }

    return {
      title: dataset.title,
      subtitle: dataset.subtitle,
      fileName: dataset.title.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
      orientation: 'landscape',
      filters: [
        { label: 'Chapter Date Filter', value: activeDateLabel },
        { label: 'Modal From Date', value: startDate || 'All' },
        { label: 'Modal To Date', value: endDate || 'All' },
        { label: 'Search', value: searchQuery.trim() || 'None' },
      ],
      summary,
      sections: [
        {
          title: dataset.title,
          columns,
          rows: filtered.map((r) => ({
            memberName: r.memberName,
            companyName: r.companyName,
            businessCategory: r.businessCategory,
            chapterName: r.chapterName,
            details: r.details,
            dateStr: r.dateStr,
            status: r.status,
            amount: r.amount !== null ? formatINR(r.amount) : '-',
          })),
          emptyMessage: 'No records match the selected criteria.',
        },
      ],
    };
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={dataset.title}
      maxWidth="max-w-6xl"
    >
      <div className="space-y-4">
        {/* Top Navigation + Verification Strip */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#151C2E] hover:bg-white/10 border border-white/10 text-xs font-bold text-neutral-300 hover:text-white transition-colors cursor-pointer shrink-0"
            >
              <ArrowLeft size={14} />
              Back to Report
            </button>
            <p className="text-xs text-neutral-400 font-medium">{dataset.subtitle}</p>
          </div>
          <span className="text-[11px] font-bold text-neutral-400 bg-[#111827] border border-white/10 px-3 py-1 rounded-lg self-start sm:self-auto">
            Period: <span className="text-white">{activeDateLabel}</span>
          </span>
        </div>

        {/* Summary Count & Amount Verification Cards */}
        <div
          className={cn(
            'grid gap-3',
            dataset.showTotalAmount
              ? 'grid-cols-1 sm:grid-cols-2'
              : 'grid-cols-1'
          )}
        >
          <div className="bg-[#111827] border border-white/10 rounded-xl p-3.5 flex items-center justify-between">
            <div>
              <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider block">
                {hasLocalFilter
                  ? `Filtered Records (of ${dataset.totalCount} Card Total)`
                  : 'Total Verified Records (Matches Card Count)'}
              </span>
              <span className="text-2xl font-black text-white mt-0.5 block">
                {totalCount}
              </span>
            </div>
            <div className="w-10 h-10 rounded-xl bg-white/5 border border-white/10 flex items-center justify-center text-neutral-300">
              <FileText size={19} />
            </div>
          </div>

          {dataset.showTotalAmount && dataset.totalAmount !== null && (
            <div className="bg-[#111827] border border-emerald-500/25 rounded-xl p-3.5 flex items-center justify-between">
              <div>
                <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider block">
                  {hasLocalFilter
                    ? `Filtered Calculated Total (Card Total: ${formatINR(dataset.totalAmount)})`
                    : 'Calculated Total Amount (Matches Card Total)'}
                </span>
                <span className="text-2xl font-black text-emerald-400 mt-0.5 block">
                  {formatINR(hasLocalFilter ? filteredTotalAmount : dataset.totalAmount)}
                </span>
              </div>
              <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center text-emerald-400">
                <IndianRupee size={19} />
              </div>
            </div>
          )}
        </div>

        {/* Sub-Metric Switcher Tabs */}
        {dataset.tabs.length > 1 && (
          <div className="flex flex-wrap items-center gap-2 bg-[#111827] border border-white/10 rounded-xl p-2">
            {dataset.tabs.map((tab) => {
              const active = tab.key === dataset.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => onSelectCategory(tab.key)}
                  className={cn(
                    'px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-2',
                    active
                      ? 'bg-[#E53935] text-white shadow-sm'
                      : 'bg-[#151C2E] text-neutral-300 hover:text-white border border-white/5'
                  )}
                >
                  <span>{tab.label}</span>
                  <span
                    className={cn(
                      'px-1.5 py-0.5 rounded text-[10px] font-extrabold',
                      active
                        ? 'bg-black/25 text-white'
                        : 'bg-white/10 text-neutral-200'
                    )}
                  >
                    {tab.count}
                    {typeof tab.totalAmount === 'number'
                      ? ` • ${formatINR(tab.totalAmount)}`
                      : ''}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Search, Optional Date Filter & Export */}
        <div className="bg-[#111827] border border-white/10 rounded-xl p-3">
          <div className="flex flex-col lg:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search
                size={15}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 pointer-events-none"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by member, company, category, chapter, details, status..."
                className="w-full h-10 pl-9 pr-8 rounded-lg bg-[#151C2E] border border-white/10 text-xs text-white placeholder-neutral-400 focus:outline-none focus:border-primary transition-colors"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-white cursor-pointer"
                  aria-label="Clear search"
                >
                  <X size={14} />
                </button>
              )}
            </div>

            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
              <div className="relative flex-1 sm:w-40">
                <Calendar
                  size={13}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-400 pointer-events-none"
                />
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  aria-label="From date"
                  className="w-full h-10 pl-8 pr-2 rounded-lg bg-[#151C2E] border border-white/10 text-xs text-white focus:outline-none focus:border-primary"
                />
              </div>
              <span className="text-[11px] font-bold text-neutral-500">to</span>
              <div className="relative flex-1 sm:w-40">
                <Calendar
                  size={13}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-400 pointer-events-none"
                />
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  aria-label="To date"
                  className="w-full h-10 pl-8 pr-2 rounded-lg bg-[#151C2E] border border-white/10 text-xs text-white focus:outline-none focus:border-primary"
                />
              </div>
              {hasLocalFilter && (
                <button
                  type="button"
                  onClick={handleReset}
                  className="h-10 px-3 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-neutral-300 hover:text-white flex items-center gap-1.5 shrink-0 cursor-pointer"
                >
                  <RotateCcw size={13} />
                  Reset
                </button>
              )}
              <ReportExportMenu
                getPayload={buildExportPayload}
                label="Export"
                size="md"
              />
            </div>
          </div>
        </div>

        {/* Empty State or Records Table/Cards */}
        {paginated.length === 0 ? (
          <div className="py-14 px-4 bg-[#111827] border border-white/10 rounded-xl text-center">
            <FileText size={32} className="mx-auto text-neutral-500 mb-2 opacity-75" />
            <p className="text-sm font-bold text-white mb-1">No Records Found</p>
            <p className="text-xs text-neutral-400 max-w-md mx-auto">
              {hasLocalFilter
                ? 'No records match your search or date filter. Reset filters to see all records.'
                : 'No records are recorded for this summary card in the selected period.'}
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block bg-[#111827] border border-white/10 rounded-xl overflow-hidden">
              <div className="overflow-x-auto custom-scrollbar">
                <table className="w-full text-left border-collapse min-w-[960px]">
                  <thead>
                    <tr className="bg-[#151C2E] border-b border-white/10 text-[10px] font-extrabold text-neutral-400 uppercase tracking-wider">
                      <th className="py-3 px-3.5 whitespace-nowrap">
                        {dataset.memberColumnLabel}
                      </th>
                      <th className="py-3 px-3.5 whitespace-nowrap">Company Name</th>
                      <th className="py-3 px-3.5 whitespace-nowrap">
                        Business Category
                      </th>
                      <th className="py-3 px-3.5 whitespace-nowrap">Chapter Name</th>
                      <th className="py-3 px-3.5">{dataset.detailsColumnLabel}</th>
                      <th className="py-3 px-3.5 whitespace-nowrap">Date</th>
                      <th className="py-3 px-3.5 text-center whitespace-nowrap">
                        Status
                      </th>
                      {dataset.showAmountColumn && (
                        <th className="py-3 px-3.5 text-right whitespace-nowrap">
                          Amount
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 text-xs">
                    {paginated.map((row) => (
                      <tr
                        key={row.id}
                        className="hover:bg-white/[0.03] transition-colors"
                      >
                        <td className="py-3 px-3.5 font-bold text-white whitespace-nowrap">
                          {row.memberName}
                        </td>
                        <td className="py-3 px-3.5 font-semibold text-neutral-200 max-w-[180px]">
                          <span className="line-clamp-2 break-words">
                            {row.companyName}
                          </span>
                        </td>
                        <td className="py-3 px-3.5 text-neutral-300 max-w-[160px]">
                          <span className="line-clamp-2 break-words">
                            {row.businessCategory}
                          </span>
                        </td>
                        <td className="py-3 px-3.5 text-neutral-300 whitespace-nowrap">
                          {row.chapterName}
                        </td>
                        <td className="py-3 px-3.5 text-neutral-300 max-w-[290px]">
                          <p className="line-clamp-2 break-words" title={row.details}>
                            {row.details}
                          </p>
                        </td>
                        <td className="py-3 px-3.5 text-neutral-300 whitespace-nowrap font-medium">
                          {row.dateStr}
                        </td>
                        <td className="py-3 px-3.5 text-center whitespace-nowrap">
                          <span
                            className={cn(
                              'inline-block px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase tracking-wider border',
                              getStatusBadgeClass(row.status)
                            )}
                          >
                            {row.status}
                          </span>
                        </td>
                        {dataset.showAmountColumn && (
                          <td className="py-3 px-3.5 text-right font-extrabold text-emerald-400 whitespace-nowrap">
                            {row.amount !== null ? formatINR(row.amount) : '—'}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Mobile Responsive Cards */}
            <div className="md:hidden space-y-3">
              {paginated.map((row) => (
                <div
                  key={row.id}
                  className="bg-[#111827] border border-white/10 rounded-xl p-3.5 space-y-2.5 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-bold text-white text-sm">{row.memberName}</p>
                      <p className="text-[11px] text-neutral-400 mt-0.5">
                        {row.dateStr}
                      </p>
                    </div>
                    <span
                      className={cn(
                        'px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase tracking-wider border shrink-0',
                        getStatusBadgeClass(row.status)
                      )}
                    >
                      {row.status}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/5">
                    <div>
                      <span className="text-[10px] text-neutral-400 uppercase block">
                        Company Name
                      </span>
                      <span className="font-semibold text-neutral-200 break-words">
                        {row.companyName}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-neutral-400 uppercase block">
                        Business Category
                      </span>
                      <span className="text-neutral-300 break-words">
                        {row.businessCategory}
                      </span>
                    </div>
                    <div>
                      <span className="text-[10px] text-neutral-400 uppercase block">
                        Chapter Name
                      </span>
                      <span className="text-neutral-300">{row.chapterName}</span>
                    </div>
                    {dataset.showAmountColumn && (
                      <div>
                        <span className="text-[10px] text-neutral-400 uppercase block">
                          Amount
                        </span>
                        <span className="text-sm font-black text-emerald-400">
                          {row.amount !== null ? formatINR(row.amount) : '—'}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="pt-2 border-t border-white/5">
                    <span className="text-[10px] text-neutral-400 uppercase block mb-0.5">
                      {dataset.detailsColumnLabel}
                    </span>
                    <p className="text-neutral-300 break-words">{row.details}</p>
                  </div>
                </div>
              ))}
            </div>

            {/* Pagination Footer */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 text-xs text-neutral-300">
              <span>
                Showing{' '}
                <strong className="text-white">
                  {startIndex}–{endIndex}
                </strong>{' '}
                of <strong className="text-white">{totalCount}</strong> records
              </span>

              {totalPages > 1 && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    className="px-3 py-1.5 rounded-lg bg-[#151C2E] border border-white/10 text-white font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-white/10 flex items-center gap-1 cursor-pointer"
                  >
                    <ChevronLeft size={14} /> Prev
                  </button>
                  <span className="text-xs font-semibold text-neutral-400 px-1">
                    Page <strong className="text-white">{safePage}</strong> /{' '}
                    {totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() =>
                      setCurrentPage((p) => Math.min(totalPages, p + 1))
                    }
                    className="px-3 py-1.5 rounded-lg bg-[#151C2E] border border-white/10 text-white font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-white/10 flex items-center gap-1 cursor-pointer"
                  >
                    Next <ChevronRight size={14} />
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

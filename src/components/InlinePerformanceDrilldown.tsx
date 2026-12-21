import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  FileText,
  IndianRupee,
  Search,
  Users,
  X,
} from 'lucide-react';
import {
  filterAndPaginatePerformanceRecords,
  formatINR,
  PerformanceDetailDataset,
  PerformanceMetricTabKey,
} from '../utils/reportsDrilldown';
import { ReportExportMenu } from './ReportExportMenu';
import { ReportExportPayload } from '../utils/reportExport';
import { cn } from '../lib/utils';

interface InlinePerformanceDrilldownProps {
  dataset: PerformanceDetailDataset | null;
  onClose: () => void;
  onSelectTab?: (tab: PerformanceMetricTabKey) => void;
  onClearMemberFilter?: () => void;
  accentColor?: 'red' | 'emerald' | 'blue' | 'amber' | 'purple' | 'indigo';
  generatedBy?: string;
}

const PAGE_SIZE = 12;

function getAccentBorder(accent: InlinePerformanceDrilldownProps['accentColor']): string {
  switch (accent) {
    case 'emerald':
      return 'border-emerald-500/30';
    case 'blue':
      return 'border-blue-500/30';
    case 'amber':
      return 'border-amber-500/30';
    case 'purple':
      return 'border-purple-500/30';
    case 'indigo':
      return 'border-indigo-500/30';
    case 'red':
    default:
      return 'border-[#E53935]/30';
  }
}

function getStatusBadgeClass(status: string): string {
  const s = String(status || '').toUpperCase().trim();
  if (
    s === 'ACTIVE' ||
    s === 'COMPLETED' ||
    s === 'CONVERTED' ||
    s === 'CLOSED' ||
    s === 'PRESENT' ||
    s === 'ATTENDED' ||
    s === 'PUBLISHED' ||
    s === 'SUBSTITUTE' ||
    s === 'LATE'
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
    s === 'MEDICAL' ||
    s === 'MISSED' ||
    s === 'NOT_CONVERTED' ||
    s === 'REJECTED' ||
    s === 'CANCELLED'
  ) {
    return 'bg-red-500/15 text-red-400 border-red-500/30';
  }
  return 'bg-blue-500/15 text-blue-400 border-blue-500/30';
}

export function InlinePerformanceDrilldown({
  dataset,
  onClose,
  onSelectTab,
  onClearMemberFilter,
  accentColor = 'emerald',
  generatedBy = 'Member',
}: InlinePerformanceDrilldownProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [currentPage, setCurrentPage] = useState(1);

  useEffect(() => {
    setSearchQuery('');
    setCurrentPage(1);
  }, [dataset?.key, dataset?.activeTab, dataset?.selectedMemberFilterName]);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery]);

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
      filterAndPaginatePerformanceRecords(dataset?.records || [], {
        searchQuery,
        page: currentPage,
        pageSize: PAGE_SIZE,
      }),
    [dataset?.records, searchQuery, currentPage]
  );

  if (!dataset) return null;

  const hasSearchFilter = Boolean(searchQuery.trim());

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
    ];
    if (dataset.showDirectionColumn) {
      columns.push({ key: 'directionStatus', header: 'Given / Received', align: 'center' });
    }
    columns.push({ key: 'details', header: dataset.detailsColumnLabel });
    columns.push({ key: 'dateStr', header: 'Activity / Meeting Date' });
    columns.push({ key: 'performancePeriod', header: 'Performance Period' });
    columns.push({ key: 'status', header: 'Status', align: 'center' });
    if (dataset.showAmountColumn) {
      columns.push({ key: 'amount', header: 'Business Value (INR)', align: 'right' });
    }

    const summary: Array<{ label: string; value: string | number }> = [
      { label: 'Card Total Records', value: dataset.totalCount },
      { label: 'Displayed Matching Records', value: totalCount },
    ];
    if (dataset.showTotalAmount && dataset.totalAmount !== null) {
      summary.push({
        label: hasSearchFilter ? 'Filtered Total Amount' : 'Calculated Total Amount',
        value: formatINR(hasSearchFilter ? filteredTotalAmount : dataset.totalAmount),
      });
    }

    return {
      title: dataset.title,
      subtitle: dataset.subtitle,
      fileName: dataset.title.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
      generatedBy,
      orientation: 'landscape',
      filters: [
        { label: 'Performance Period', value: dataset.performancePeriod },
        ...(dataset.selectedMemberFilterName
          ? [{ label: 'Member Filter', value: dataset.selectedMemberFilterName }]
          : []),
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
            directionStatus: r.directionStatus,
            details: r.details,
            dateStr: r.dateStr,
            performancePeriod: r.performancePeriod,
            status: r.status,
            amount: r.amount !== null ? formatINR(r.amount) : '-',
          })),
          emptyMessage: 'No records found matching the selected filters.',
        },
      ],
    };
  };

  return (
    <div
      className={cn(
        'bg-[#0B1220] border rounded-2xl p-4 sm:p-5 space-y-4 shadow-[0_12px_32px_rgba(0,0,0,0.45)] transition-all',
        getAccentBorder(accentColor)
      )}
    >
      {/* Header Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-white/10 pb-3.5">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm sm:text-base font-black text-white tracking-tight">
              {dataset.title}
            </h3>
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-extrabold bg-white/5 border border-white/10 text-neutral-300">
              {dataset.performancePeriod}
            </span>
            {dataset.selectedMemberFilterName && (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                <Users size={11} />
                Member: {dataset.selectedMemberFilterName}
                {onClearMemberFilter && (
                  <button
                    type="button"
                    onClick={onClearMemberFilter}
                    className="ml-1 underline hover:text-white cursor-pointer"
                  >
                    Show All
                  </button>
                )}
              </span>
            )}
          </div>
          <p className="text-xs font-medium text-[#9CA3AF]">{dataset.subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <ReportExportMenu
            mode="buttons"
            getPayload={buildExportPayload}
            size="sm"
          />
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-neutral-200 hover:text-white transition-colors cursor-pointer"
            aria-label="Close detailed table"
          >
            <X size={14} />
            <span>Close</span>
          </button>
        </div>
      </div>

      {/* Optional Switch Tabs */}
      {dataset.tabs && dataset.tabs.length > 0 && onSelectTab && (
        <div className="flex flex-wrap items-center gap-2">
          {dataset.tabs.map((tab) => {
            const isTabActive = tab.key === dataset.activeTab;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => onSelectTab(tab.key)}
                className={cn(
                  'inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer',
                  isTabActive
                    ? 'bg-[#E53935]/15 text-[#E53935] border-[#E53935]/40'
                    : 'bg-[#111827] text-neutral-300 border-white/10 hover:bg-white/5 hover:text-white'
                )}
              >
                <span>{tab.label}</span>
                <span className="px-1.5 py-0.5 rounded-md text-[10px] font-black bg-white/10 text-white">
                  {tab.count}
                </span>
                {typeof tab.totalAmount === 'number' && tab.totalAmount > 0 && (
                  <span className="text-[10px] font-bold text-emerald-400">
                    ({formatINR(tab.totalAmount)})
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Summary Verification Cards + Search */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="bg-[#111827] border border-white/10 rounded-xl px-3.5 py-2.5 flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-white/5 border border-white/10 flex items-center justify-center text-neutral-300">
              <FileText size={15} />
            </div>
            <div>
              <span className="text-[10px] font-bold text-[#9CA3AF] uppercase tracking-wider block">
                {hasSearchFilter
                  ? `Matching Records (of ${dataset.totalCount} Total)`
                  : 'Total Records (Matches Card Count)'}
              </span>
              <span className="text-lg font-black text-white leading-tight block">
                {totalCount}
              </span>
            </div>
          </div>

          {dataset.showTotalAmount && dataset.totalAmount !== null && (
            <div className="bg-[#111827] border border-emerald-500/25 rounded-xl px-3.5 py-2.5 flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center text-emerald-400">
                <IndianRupee size={15} />
              </div>
              <div>
                <span className="text-[10px] font-bold text-[#9CA3AF] uppercase tracking-wider block">
                  {hasSearchFilter
                    ? `Filtered Total (Card: ${formatINR(dataset.totalAmount)})`
                    : 'Calculated Total Amount'}
                </span>
                <span className="text-lg font-black text-emerald-400 leading-tight block">
                  {formatINR(hasSearchFilter ? filteredTotalAmount : dataset.totalAmount)}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Search Box */}
        <div className="relative w-full md:w-72">
          <Search
            size={14}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-[#9CA3AF] pointer-events-none"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search member, company, details..."
            className="w-full h-9 pl-9 pr-8 rounded-xl bg-[#111827] border border-white/10 text-xs font-medium text-white placeholder-[#9CA3AF] focus:outline-none focus:border-[#E53935] transition-colors"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#9CA3AF] hover:text-white cursor-pointer"
              aria-label="Clear search"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Records Content */}
      {paginated.length === 0 ? (
        <div className="bg-[#111827] border border-white/5 rounded-xl py-10 px-4 text-center">
          <p className="text-xs sm:text-sm font-bold text-[#9CA3AF]">
            {hasSearchFilter
              ? 'No records match your search query.'
              : 'No underlying records found for this selection.'}
          </p>
        </div>
      ) : (
        <>
          {/* Mobile Card View (< 640px) */}
          <div className="sm:hidden space-y-2.5">
            {paginated.map((rec) => (
              <div
                key={rec.id}
                className="bg-[#111827] border border-white/10 rounded-xl p-3.5 space-y-2"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-white truncate">{rec.memberName}</p>
                    <p className="text-[11px] font-medium text-[#9CA3AF] truncate">
                      {rec.companyName} • {rec.businessCategory}
                    </p>
                    <p className="text-[10px] font-semibold text-neutral-400 truncate">
                      Chapter: {rec.chapterName}
                    </p>
                  </div>
                  <span
                    className={cn(
                      'px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border shrink-0',
                      getStatusBadgeClass(rec.status)
                    )}
                  >
                    {rec.status}
                  </span>
                </div>

                <p className="text-xs text-neutral-200 leading-relaxed">{rec.details}</p>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-white/5 text-[11px]">
                  <span className="text-[#9CA3AF] font-semibold">
                    {rec.dateStr}
                    {dataset.showDirectionColumn ? ` • ${rec.directionStatus}` : ''}
                  </span>
                  {dataset.showAmountColumn && rec.amount !== null && (
                    <span className="font-extrabold text-emerald-400">
                      {formatINR(rec.amount)}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Desktop / Tablet Table View (>= 640px) */}
          <div className="hidden sm:block bg-[#111827] border border-white/10 rounded-xl overflow-hidden">
            <div className="overflow-x-auto max-h-[420px] custom-scrollbar">
              <table className="w-full text-left border-collapse min-w-[920px]">
                <thead className="bg-[#0F172A] sticky top-0 z-10">
                  <tr className="border-b border-white/10 text-[10px] font-extrabold text-[#9CA3AF] uppercase tracking-wider">
                    <th className="px-3.5 py-2.5">{dataset.memberColumnLabel}</th>
                    <th className="px-3.5 py-2.5">Company Name</th>
                    <th className="px-3.5 py-2.5">Business Category</th>
                    <th className="px-3.5 py-2.5">Chapter Name</th>
                    {dataset.showDirectionColumn && (
                      <th className="px-3.5 py-2.5 text-center">Given / Received</th>
                    )}
                    <th className="px-3.5 py-2.5">{dataset.detailsColumnLabel}</th>
                    <th className="px-3.5 py-2.5 whitespace-nowrap">Date</th>
                    <th className="px-3.5 py-2.5 whitespace-nowrap">Performance Period</th>
                    <th className="px-3.5 py-2.5 text-center">Status</th>
                    {dataset.showAmountColumn && (
                      <th className="px-3.5 py-2.5 text-right whitespace-nowrap">
                        Business Value
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 text-xs">
                  {paginated.map((rec) => (
                    <tr key={rec.id} className="hover:bg-white/[0.025] transition-colors">
                      <td className="px-3.5 py-2.5 font-bold text-white whitespace-nowrap">
                        {rec.memberName}
                      </td>
                      <td className="px-3.5 py-2.5 text-neutral-300">{rec.companyName}</td>
                      <td className="px-3.5 py-2.5 text-[#9CA3AF]">{rec.businessCategory}</td>
                      <td className="px-3.5 py-2.5 text-neutral-300 whitespace-nowrap">
                        {rec.chapterName}
                      </td>
                      {dataset.showDirectionColumn && (
                        <td className="px-3.5 py-2.5 text-center whitespace-nowrap">
                          <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-white/5 border border-white/10 text-neutral-200">
                            {rec.directionStatus}
                          </span>
                        </td>
                      )}
                      <td className="px-3.5 py-2.5 text-neutral-200 max-w-xs">{rec.details}</td>
                      <td className="px-3.5 py-2.5 text-neutral-300 whitespace-nowrap">
                        {rec.dateStr}
                      </td>
                      <td className="px-3.5 py-2.5 text-[#9CA3AF] whitespace-nowrap">
                        {rec.performancePeriod}
                      </td>
                      <td className="px-3.5 py-2.5 text-center whitespace-nowrap">
                        <span
                          className={cn(
                            'px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border',
                            getStatusBadgeClass(rec.status)
                          )}
                        >
                          {rec.status}
                        </span>
                      </td>
                      {dataset.showAmountColumn && (
                        <td className="px-3.5 py-2.5 text-right font-extrabold text-emerald-400 whitespace-nowrap">
                          {rec.amount !== null ? formatINR(rec.amount) : '—'}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
                {dataset.showTotalAmount && dataset.totalAmount !== null && (
                  <tfoot className="bg-[#0F172A] border-t border-white/10 text-xs font-black">
                    <tr>
                      <td
                        colSpan={dataset.showDirectionColumn ? 8 : 7}
                        className="px-3.5 py-2.5 text-white"
                      >
                        TOTAL ({totalCount} {totalCount === 1 ? 'Record' : 'Records'})
                      </td>
                      <td className="px-3.5 py-2.5 text-center text-[#9CA3AF]">—</td>
                      <td className="px-3.5 py-2.5 text-right text-emerald-400 whitespace-nowrap">
                        {formatINR(hasSearchFilter ? filteredTotalAmount : dataset.totalAmount)}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>

          {/* Pagination Footer */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[#9CA3AF] pt-1">
            <span>
              Showing <span className="font-bold text-white">{startIndex}</span>–
              <span className="font-bold text-white">{endIndex}</span> of{' '}
              <span className="font-bold text-white">{totalCount}</span> records
            </span>

            {totalPages > 1 && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#111827] border border-white/10 text-xs font-bold text-neutral-200 hover:bg-white/5 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  <ChevronLeft size={14} />
                  Prev
                </button>
                <span className="px-2.5 py-1 text-xs font-bold text-white">
                  Page {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#111827] border border-white/10 text-xs font-bold text-neutral-200 hover:bg-white/5 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                >
                  Next
                  <ChevronRight size={14} />
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

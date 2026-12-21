import React, { useMemo, useState, useEffect } from 'react';
import {
  Search,
  Calendar,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  IndianRupee,
  FileText,
  ArrowUpRight,
  ArrowDownLeft,
  X,
} from 'lucide-react';
import { Modal } from '../Modal';
import { BusinessTransactionRow } from '../../utils/referralAnalytics';
import { safeFormat as format } from '../../utils/dateUtils';
import { getISTDayBounds } from '../../utils/growthScore';
import { cn } from '../../lib/utils';
import { ReportExportMenu } from '../ReportExportMenu';
import { ReportExportPayload } from '../../utils/reportExport';

interface BusinessValueDetailsModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  transactions: BusinessTransactionRow[];
  initialDirection?: 'all' | 'given' | 'received';
  showDirectionFilter?: boolean;
  loading?: boolean;
  emptyMessage?: string;
}

const PAGE_SIZE = 10;

export function filterAndPaginateTransactions(
  transactions: BusinessTransactionRow[],
  options: {
    searchQuery?: string;
    direction?: 'all' | 'given' | 'received';
    startDate?: string;
    endDate?: string;
    page?: number;
    pageSize?: number;
  }
) {
  const {
    searchQuery = '',
    direction = 'all',
    startDate = '',
    endDate = '',
    page = 1,
    pageSize = PAGE_SIZE,
  } = options;

  const q = searchQuery.trim().toLowerCase();
  const startBounds = startDate ? getISTDayBounds(startDate).start : null;
  const endBounds = endDate ? getISTDayBounds(endDate).end : null;

  const filtered = (transactions || []).filter((row) => {
    if (direction === 'given' && row.directionForUser !== 'given' && row.directionForUser !== 'both') {
      return false;
    }
    if (direction === 'received' && row.directionForUser !== 'received' && row.directionForUser !== 'both') {
      return false;
    }

    if (startBounds && row.rawDate && row.rawDate < startBounds) return false;
    if (endBounds && row.rawDate && row.rawDate > endBounds) return false;

    if (q) {
      const haystacks = [
        row.displayReferralId,
        row.referralId,
        row.givenByName,
        row.receivedByName,
        row.customerName,
        row.businessDescription,
        row.status,
      ];
      const matched = haystacks.some((val) => String(val || '').toLowerCase().includes(q));
      if (!matched) return false;
    }

    return true;
  });

  const totalBusinessValue = filtered.reduce((sum, r) => sum + (Number(r.businessValue) || 0), 0);
  const totalSlipAmount = filtered.reduce((sum, r) => sum + (Number(r.thankYouSlipAmount) || 0), 0);
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIdx = (safePage - 1) * pageSize;
  const paginated = filtered.slice(startIdx, startIdx + pageSize);

  return {
    filtered,
    paginated,
    totalCount: filtered.length,
    totalBusinessValue,
    totalSlipAmount,
    totalPages,
    currentPage: safePage,
  };
}

function getStatusBadgeClass(status: string): string {
  const s = String(status || '').toUpperCase().trim();
  if (s === 'COMPLETED' || s === 'CONVERTED' || s === 'CLOSED' || s === 'OFFLINE COMPLETED') {
    return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30';
  }
  if (s === 'CONTACTED' || s === 'IN PROGRESS' || s === 'IN_PROGRESS') {
    return 'bg-blue-500/15 text-blue-400 border-blue-500/30';
  }
  if (s === 'NOT_CONVERTED' || s === 'CLOSED - NOT CONVERTED' || s === 'REJECTED' || s === 'CANCELLED') {
    return 'bg-red-500/15 text-red-400 border-red-500/30';
  }
  return 'bg-amber-500/15 text-amber-400 border-amber-500/30';
}

export function BusinessValueDetailsModal({
  isOpen,
  onClose,
  title = 'Business Value — Transaction Details',
  transactions,
  initialDirection = 'all',
  showDirectionFilter = true,
  loading = false,
  emptyMessage = 'No business transactions recorded for the selected filters.',
}: BusinessValueDetailsModalProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [direction, setDirection] = useState<'all' | 'given' | 'received'>(initialDirection);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [currentPage, setCurrentPage] = useState(1);

  useEffect(() => {
    if (isOpen) {
      setDirection(initialDirection);
      setCurrentPage(1);
    }
  }, [isOpen, initialDirection]);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchQuery, direction, startDate, endDate]);

  const hasUserScopedDirections = useMemo(
    () => transactions.some((t) => t.directionForUser === 'given' || t.directionForUser === 'received' || t.directionForUser === 'both'),
    [transactions]
  );

  const {
    filtered,
    paginated,
    totalCount,
    totalBusinessValue,
    totalSlipAmount,
    totalPages,
    currentPage: safePage,
  } = useMemo(
    () =>
      filterAndPaginateTransactions(transactions, {
        searchQuery,
        direction: showDirectionFilter && hasUserScopedDirections ? direction : 'all',
        startDate,
        endDate,
        page: currentPage,
        pageSize: PAGE_SIZE,
      }),
    [transactions, searchQuery, direction, showDirectionFilter, hasUserScopedDirections, startDate, endDate, currentPage]
  );

  const buildExportPayload = (): ReportExportPayload => {
    const scopeLabel =
      showDirectionFilter && hasUserScopedDirections
        ? direction === 'given'
          ? 'Business Given (Sent)'
          : direction === 'received'
            ? 'Business Received'
            : 'All Authorized'
        : 'All Transactions';
    return {
      title,
      subtitle: 'Complete Transaction Breakdown (All Matching Records)',
      fileName: title.toLowerCase().replace(/[^a-z0-9]+/g, '_'),
      orientation: 'landscape',
      filters: [
        { label: 'Scope', value: scopeLabel },
        { label: 'From Date', value: startDate || 'All' },
        { label: 'To Date', value: endDate || 'All' },
        { label: 'Search Query', value: searchQuery.trim() },
      ],
      summary: [
        { label: 'Matching Transactions', value: totalCount },
        { label: 'Total Business Value', value: `₹${Math.round(totalBusinessValue).toLocaleString('en-IN')}` },
        { label: 'Total Thank You Slip Amount', value: `₹${Math.round(totalSlipAmount).toLocaleString('en-IN')}` },
      ],
      sections: [
        {
          title: 'Business Value Transactions',
          columns: [
            { key: 'date', header: 'Date' },
            { key: 'referralId', header: 'Referral ID' },
            { key: 'givenBy', header: 'Given By' },
            { key: 'receivedBy', header: 'Received By' },
            { key: 'customerName', header: 'Customer / Business Name' },
            { key: 'description', header: 'Business Description' },
            { key: 'businessValue', header: 'Business Value (INR)', align: 'right' },
            { key: 'slipAmount', header: 'Thank You Slip Amount (INR)', align: 'right' },
            { key: 'status', header: 'Status', align: 'center' },
          ],
          rows: filtered.map((row) => ({
            date: row.rawDate ? format(row.rawDate, 'dd MMM yyyy') : 'N/A',
            referralId: row.displayReferralId || row.referralId || 'N/A',
            givenBy: row.givenByName || '',
            receivedBy: row.receivedByName || '',
            customerName: row.customerName || '',
            description: row.businessDescription || '',
            businessValue: `₹${Math.round(row.businessValue || 0).toLocaleString('en-IN')}`,
            slipAmount: `₹${Math.round(row.thankYouSlipAmount || 0).toLocaleString('en-IN')}`,
            status: row.status || '',
          })),
          emptyMessage,
        },
      ],
    };
  };

  const handleResetFilters = () => {
    setSearchQuery('');
    setDirection(initialDirection);
    setStartDate('');
    setEndDate('');
    setCurrentPage(1);
  };

  const hasActiveFilters = Boolean(searchQuery || startDate || endDate || direction !== 'all');

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={title} maxWidth="max-w-6xl">
      <div className="space-y-4">
        {/* Summary Totals Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="bg-[#111827] border border-white/10 rounded-xl p-3.5 flex items-center justify-between">
            <div>
              <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider block">
                Matching Transactions
              </span>
              <span className="text-xl font-black text-white mt-0.5 block">{totalCount}</span>
            </div>
            <div className="w-9 h-9 rounded-lg bg-white/5 border border-white/10 flex items-center justify-center text-neutral-300">
              <FileText size={18} />
            </div>
          </div>

          <div className="bg-[#111827] border border-emerald-500/20 rounded-xl p-3.5 flex items-center justify-between">
            <div>
              <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider block">
                Total Business Value
              </span>
              <span className="text-xl font-black text-emerald-400 mt-0.5 block">
                ₹{Math.round(totalBusinessValue).toLocaleString('en-IN')}
              </span>
            </div>
            <div className="w-9 h-9 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
              <IndianRupee size={18} />
            </div>
          </div>

          <div className="bg-[#111827] border border-cyan-500/20 rounded-xl p-3.5 flex items-center justify-between">
            <div>
              <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider block">
                Total Thank You Slip Amount
              </span>
              <span className="text-xl font-black text-cyan-400 mt-0.5 block">
                ₹{Math.round(totalSlipAmount).toLocaleString('en-IN')}
              </span>
            </div>
            <div className="w-9 h-9 rounded-lg bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center text-cyan-400">
              <IndianRupee size={18} />
            </div>
          </div>
        </div>

        {/* Filters & Search */}
        <div className="bg-[#111827] border border-white/10 rounded-xl p-3 space-y-3">
          <div className="flex flex-col lg:flex-row gap-2.5">
            {/* Search Input */}
            <div className="relative flex-1">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by Referral ID, member, customer, description, status..."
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

            {/* Date Filters */}
            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
              <div className="relative flex-1 sm:w-40">
                <Calendar size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-400 pointer-events-none" />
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
                <Calendar size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-400 pointer-events-none" />
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  aria-label="To date"
                  className="w-full h-10 pl-8 pr-2 rounded-lg bg-[#151C2E] border border-white/10 text-xs text-white focus:outline-none focus:border-primary"
                />
              </div>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleResetFilters}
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

          {showDirectionFilter && hasUserScopedDirections && (
            <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-white/5">
              <span className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider mr-1">
                Scope:
              </span>
              {[
                { key: 'all', label: 'All Authorized' },
                { key: 'given', label: 'Business Given (Sent)' },
                { key: 'received', label: 'Business Received' },
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setDirection(tab.key as any)}
                  className={cn(
                    'px-3 py-1.5 rounded-lg text-[11px] font-bold transition-colors cursor-pointer',
                    direction === tab.key
                      ? 'bg-[#E53935] text-white'
                      : 'bg-[#151C2E] text-neutral-300 hover:text-white border border-white/5'
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Loading / Empty / Table */}
        {loading ? (
          <div className="py-16 flex flex-col items-center justify-center text-neutral-400 gap-3">
            <div className="w-8 h-8 border-2 border-[#E53935] border-t-transparent rounded-full animate-spin" />
            <p className="text-xs font-bold uppercase tracking-wider">Loading transaction details...</p>
          </div>
        ) : paginated.length === 0 ? (
          <div className="py-14 px-4 bg-[#111827] border border-white/10 rounded-xl text-center">
            <FileText size={32} className="mx-auto text-neutral-500 mb-2 opacity-75" />
            <p className="text-sm font-bold text-white mb-1">No Business Transactions Found</p>
            <p className="text-xs text-neutral-400 max-w-md mx-auto">{emptyMessage}</p>
          </div>
        ) : (
          <>
            {/* Desktop Table (9 Required Columns) */}
            <div className="hidden md:block bg-[#111827] border border-white/10 rounded-xl overflow-hidden">
              <div className="overflow-x-auto custom-scrollbar">
                <table className="w-full text-left border-collapse min-w-[980px]">
                  <thead>
                    <tr className="bg-[#151C2E] border-b border-white/10 text-[10px] font-extrabold text-neutral-400 uppercase tracking-wider">
                      <th className="py-3 px-3.5 whitespace-nowrap">Date</th>
                      <th className="py-3 px-3.5 whitespace-nowrap">Referral ID</th>
                      <th className="py-3 px-3.5 whitespace-nowrap">Given By</th>
                      <th className="py-3 px-3.5 whitespace-nowrap">Received By</th>
                      <th className="py-3 px-3.5 whitespace-nowrap">Customer / Business Name</th>
                      <th className="py-3 px-3.5">Business Description</th>
                      <th className="py-3 px-3.5 text-right whitespace-nowrap">Business Value</th>
                      <th className="py-3 px-3.5 text-right whitespace-nowrap">Thank You Slip Amount</th>
                      <th className="py-3 px-3.5 text-center whitespace-nowrap">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5 text-xs">
                    {paginated.map((row) => (
                      <tr key={row.id} className="hover:bg-white/[0.03] transition-colors">
                        <td className="py-3 px-3.5 text-neutral-300 whitespace-nowrap font-medium">
                          {row.rawDate ? format(row.rawDate, 'dd MMM yyyy') : 'N/A'}
                        </td>
                        <td className="py-3 px-3.5 whitespace-nowrap">
                          <span
                            title={row.referralId}
                            className="font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-white/5 border border-white/10 text-neutral-200"
                          >
                            {row.displayReferralId}
                          </span>
                        </td>
                        <td className="py-3 px-3.5 font-semibold text-white whitespace-nowrap">
                          <span className="inline-flex items-center gap-1">
                            {row.directionForUser === 'given' && (
                              <ArrowUpRight size={13} className="text-emerald-400 shrink-0" />
                            )}
                            {row.givenByName}
                          </span>
                        </td>
                        <td className="py-3 px-3.5 font-semibold text-white whitespace-nowrap">
                          <span className="inline-flex items-center gap-1">
                            {row.directionForUser === 'received' && (
                              <ArrowDownLeft size={13} className="text-cyan-400 shrink-0" />
                            )}
                            {row.receivedByName}
                          </span>
                        </td>
                        <td className="py-3 px-3.5 font-semibold text-neutral-200">
                          {row.customerName}
                        </td>
                        <td className="py-3 px-3.5 text-neutral-300 max-w-[220px]">
                          <p className="line-clamp-2 break-words" title={row.businessDescription}>
                            {row.businessDescription}
                          </p>
                        </td>
                        <td className="py-3 px-3.5 text-right font-extrabold text-emerald-400 whitespace-nowrap">
                          ₹{Math.round(row.businessValue).toLocaleString('en-IN')}
                        </td>
                        <td className="py-3 px-3.5 text-right font-bold text-cyan-300 whitespace-nowrap">
                          ₹{Math.round(row.thankYouSlipAmount).toLocaleString('en-IN')}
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
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Mobile Responsive Transaction Cards */}
            <div className="md:hidden space-y-3">
              {paginated.map((row) => (
                <div
                  key={row.id}
                  className="bg-[#111827] border border-white/10 rounded-xl p-3.5 space-y-2.5 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="font-mono text-[10px] font-bold px-2 py-0.5 rounded bg-white/5 border border-white/10 text-neutral-300">
                        {row.displayReferralId}
                      </span>
                      <p className="text-[11px] text-neutral-400 mt-1">
                        {row.rawDate ? format(row.rawDate, 'dd MMM yyyy') : 'N/A'}
                      </p>
                    </div>
                    <span
                      className={cn(
                        'px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase tracking-wider border',
                        getStatusBadgeClass(row.status)
                      )}
                    >
                      {row.status}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-1 border-t border-white/5">
                    <div>
                      <span className="text-[10px] text-neutral-400 uppercase block">Given By</span>
                      <span className="font-bold text-white">{row.givenByName}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-neutral-400 uppercase block">Received By</span>
                      <span className="font-bold text-white">{row.receivedByName}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-neutral-400 uppercase block">Customer / Business</span>
                      <span className="font-semibold text-neutral-200">{row.customerName}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-neutral-400 uppercase block">Business Description</span>
                      <span className="text-neutral-300 line-clamp-2">{row.businessDescription}</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/5">
                    <div className="bg-[#151C2E] rounded-lg p-2">
                      <span className="text-[10px] text-neutral-400 uppercase block">Business Value</span>
                      <span className="text-sm font-black text-emerald-400">
                        ₹{Math.round(row.businessValue).toLocaleString('en-IN')}
                      </span>
                    </div>
                    <div className="bg-[#151C2E] rounded-lg p-2">
                      <span className="text-[10px] text-neutral-400 uppercase block">Thank You Slip Amount</span>
                      <span className="text-sm font-black text-cyan-300">
                        ₹{Math.round(row.thankYouSlipAmount).toLocaleString('en-IN')}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Pagination Bar */}
            {totalPages > 1 && (
              <div className="flex items-center justify-between pt-2 text-xs text-neutral-300">
                <span>
                  Page <strong className="text-white">{safePage}</strong> of{' '}
                  <strong className="text-white">{totalPages}</strong> ({totalCount} total)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    className="px-3 py-1.5 rounded-lg bg-[#151C2E] border border-white/10 text-white font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-white/10 flex items-center gap-1 cursor-pointer"
                  >
                    <ChevronLeft size={14} /> Prev
                  </button>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    className="px-3 py-1.5 rounded-lg bg-[#151C2E] border border-white/10 text-white font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-white/10 flex items-center gap-1 cursor-pointer"
                  >
                    Next <ChevronRight size={14} />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

import React, { useState, useRef, useEffect } from 'react';
import { Download, FileSpreadsheet, FileText, ChevronDown, Loader2 } from 'lucide-react';
import { exportReport, ExportFormat, ReportExportPayload } from '../utils/reportExport';
import { showError, showSuccess } from '../services/toastService';
import { cn } from '../lib/utils';

interface ReportExportMenuProps {
  getPayload: () => ReportExportPayload | Promise<ReportExportPayload>;
  label?: string;
  mode?: 'dropdown' | 'buttons';
  variant?: 'dark' | 'light';
  size?: 'sm' | 'md';
  align?: 'left' | 'right';
  className?: string;
  disabled?: boolean;
}

export function ReportExportMenu({
  getPayload,
  label = 'Export',
  mode = 'dropdown',
  variant = 'dark',
  size = 'sm',
  align = 'right',
  className,
  disabled = false,
}: ReportExportMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<ExportFormat | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleKey);
    };
  }, [isOpen]);

  const handleExport = async (format: ExportFormat) => {
    if (exportingFormat || disabled) return;
    setExportingFormat(format);
    setIsOpen(false);
    try {
      const payload = await getPayload();
      const totalRows = payload.sections.reduce((sum, s) => sum + s.rows.length, 0);
      await exportReport(format, payload);
      const formatLabel = format === 'csv' ? 'CSV' : format === 'pdf' ? 'PDF' : 'Excel';
      showSuccess(
        totalRows > 0
          ? `${formatLabel} report exported (${totalRows} record${totalRows === 1 ? '' : 's'}).`
          : `${formatLabel} report exported.`
      );
    } catch (err: any) {
      console.error(`Report export (${format}) failed:`, err);
      showError(err?.message || `Failed to export ${format.toUpperCase()} report.`);
    } finally {
      setExportingFormat(null);
    }
  };

  if (mode === 'buttons') {
    const btnBase =
      variant === 'light'
        ? 'border border-slate-200 bg-white hover:bg-slate-50 text-slate-700'
        : 'border border-white/10 bg-[#151C2E] hover:bg-white/10 text-neutral-200 hover:text-white';

    return (
      <div className={cn('inline-flex flex-wrap items-center gap-1.5', className)}>
        {(
          [
            { format: 'csv' as ExportFormat, text: 'CSV', icon: FileText, accent: 'text-sky-400' },
            { format: 'pdf' as ExportFormat, text: 'PDF', icon: FileText, accent: 'text-red-400' },
            { format: 'xlsx' as ExportFormat, text: 'Excel', icon: FileSpreadsheet, accent: 'text-emerald-400' },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          const isBusy = exportingFormat === item.format;
          return (
            <button
              key={item.format}
              type="button"
              disabled={disabled || Boolean(exportingFormat)}
              onClick={() => handleExport(item.format)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-lg font-bold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0',
                size === 'sm' ? 'px-2.5 py-1.5 text-[11px]' : 'px-3 py-2 text-xs',
                btnBase
              )}
              title={`Download ${item.text}`}
            >
              {isBusy ? (
                <Loader2 size={13} className="animate-spin shrink-0" />
              ) : (
                <Icon size={13} className={cn('shrink-0', variant === 'light' ? 'text-slate-600' : item.accent)} />
              )}
              <span>{item.text}</span>
            </button>
          );
        })}
      </div>
    );
  }

  const triggerClasses =
    variant === 'light'
      ? 'bg-slate-900 hover:bg-slate-800 text-white border border-slate-900 shadow-sm'
      : 'bg-[#151C2E] hover:bg-[#1E293B] text-white border border-white/15 shadow-sm';

  const menuClasses =
    variant === 'light'
      ? 'bg-white border border-slate-200 text-slate-800 shadow-xl'
      : 'bg-[#0F172A] border border-white/15 text-neutral-100 shadow-2xl';

  const menuItemClasses =
    variant === 'light'
      ? 'hover:bg-slate-100 text-slate-700'
      : 'hover:bg-white/10 text-neutral-200 hover:text-white';

  return (
    <div ref={containerRef} className={cn('relative inline-block shrink-0', className)}>
      <button
        type="button"
        disabled={disabled || Boolean(exportingFormat)}
        onClick={() => setIsOpen((prev) => !prev)}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        className={cn(
          'inline-flex items-center justify-center gap-1.5 rounded-xl font-bold transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap',
          size === 'sm' ? 'h-9 px-3 text-xs' : 'h-10 px-4 text-xs uppercase tracking-wider',
          triggerClasses
        )}
      >
        {exportingFormat ? (
          <Loader2 size={14} className="animate-spin shrink-0" />
        ) : (
          <Download size={14} className="shrink-0" />
        )}
        <span>{exportingFormat ? `Exporting ${exportingFormat.toUpperCase()}...` : label}</span>
        <ChevronDown
          size={13}
          className={cn('shrink-0 transition-transform duration-150', isOpen && 'rotate-180')}
        />
      </button>

      {isOpen && (
        <div
          role="menu"
          className={cn(
            'absolute z-50 mt-1.5 w-48 rounded-xl p-1.5 animate-in fade-in zoom-in-95 duration-100',
            align === 'right' ? 'right-0' : 'left-0',
            menuClasses
          )}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => handleExport('csv')}
            className={cn(
              'w-full px-3 py-2 rounded-lg text-left text-xs font-semibold flex items-center justify-between gap-2 transition-colors cursor-pointer',
              menuItemClasses
            )}
          >
            <span className="flex items-center gap-2">
              <FileText size={14} className="text-sky-500 shrink-0" />
              Download CSV
            </span>
            <span className="text-[10px] opacity-60 font-mono">.csv</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => handleExport('pdf')}
            className={cn(
              'w-full px-3 py-2 rounded-lg text-left text-xs font-semibold flex items-center justify-between gap-2 transition-colors cursor-pointer',
              menuItemClasses
            )}
          >
            <span className="flex items-center gap-2">
              <FileText size={14} className="text-red-500 shrink-0" />
              Download PDF
            </span>
            <span className="text-[10px] opacity-60 font-mono">.pdf</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => handleExport('xlsx')}
            className={cn(
              'w-full px-3 py-2 rounded-lg text-left text-xs font-semibold flex items-center justify-between gap-2 transition-colors cursor-pointer',
              menuItemClasses
            )}
          >
            <span className="flex items-center gap-2">
              <FileSpreadsheet size={14} className="text-emerald-500 shrink-0" />
              Download Excel
            </span>
            <span className="text-[10px] opacity-60 font-mono">.xlsx</span>
          </button>
        </div>
      )}
    </div>
  );
}

import React, { useState, useRef, useEffect } from 'react';
import { Download, FileSpreadsheet, FileText, FileCode, ChevronDown } from 'lucide-react';
import { exportReportData } from '../utils/reportExport';

interface ReportExportDropdownProps {
  title: string;
  headers: string[];
  rows: (string | number)[][];
  filename?: string;
  className?: string;
}

export function ReportExportDropdown({
  title,
  headers,
  rows,
  filename = 'report',
  className = ''
}: ReportExportDropdownProps) {
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const handleExport = (format: 'csv' | 'excel' | 'pdf') => {
    setIsOpen(false);
    exportReportData(format, title, headers, rows, filename);
  };

  return (
    <div className={`relative inline-block text-left ${className}`} ref={dropdownRef}>
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold uppercase tracking-wider transition-all shadow-sm cursor-pointer"
      >
        <Download size={14} />
        <span>Export Report</span>
        <ChevronDown size={14} className={`transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
      </button>

      {isOpen && (
        <div className="absolute right-0 mt-2 w-48 rounded-xl bg-[#151C2E] border border-white/10 shadow-2xl z-50 py-1.5 divide-y divide-white/5">
          <div className="px-3 py-1.5 text-[10px] font-bold text-neutral-400 uppercase tracking-wider">
            Export Formats
          </div>
          <div className="py-1">
            <button
              type="button"
              onClick={() => handleExport('csv')}
              className="w-full px-3 py-2 text-left text-xs font-semibold text-white hover:bg-white/10 flex items-center gap-2.5 transition-colors cursor-pointer"
            >
              <FileCode size={14} className="text-amber-400" />
              <span>CSV (.csv)</span>
            </button>
            <button
              type="button"
              onClick={() => handleExport('excel')}
              className="w-full px-3 py-2 text-left text-xs font-semibold text-white hover:bg-white/10 flex items-center gap-2.5 transition-colors cursor-pointer"
            >
              <FileSpreadsheet size={14} className="text-emerald-400" />
              <span>Excel (.xlsx)</span>
            </button>
            <button
              type="button"
              onClick={() => handleExport('pdf')}
              className="w-full px-3 py-2 text-left text-xs font-semibold text-white hover:bg-white/10 flex items-center gap-2.5 transition-colors cursor-pointer"
            >
              <FileText size={14} className="text-red-400" />
              <span>PDF (.pdf)</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

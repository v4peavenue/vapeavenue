import React, { useState, useEffect } from 'react';
import { format, subDays, startOfMonth, endOfMonth, startOfYear, endOfYear, subMonths } from 'date-fns';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Calendar, Calculator, Loader2, RotateCcw, AlertTriangle, CheckCircle2, Info, RefreshCw, MapPin, HardDrive, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { formatCacheTimestamp } from '@/lib/reportCache';
import { isReadQuotaError, isReadQuotaLimitActive, markReadQuotaHit } from '@/lib/syncQueue';

export interface DateRangePreset {
  label: string;
  key: string;
  getRange?: () => { start: string; end: string };
}

export interface GuardrailCacheInfo {
  savedAt: string;
  recordCount?: number;
  hitSafetyCap?: boolean;
}

export interface DateRangeQueryGuardrailProps {
  title?: string;
  badgeLabel?: string;
  description?: string;
  startDate: string;
  endDate: string;
  onStartDateChange: (val: string) => void;
  onEndDateChange: (val: string) => void;
  onApplyQuery: (startDate: string, endDate: string) => Promise<void> | void;
  onReset?: () => void;
  isQueryApplied?: boolean;
  activeLoadedRange?: { start: string; end: string } | null;
  calculateDocCount: (startDate: string, endDate: string) => Promise<number>;
  /** Optional: return true if matching range was served straight from browser cache (0 reads) */
  onCheckCache?: (startDate: string, endDate: string) => Promise<boolean>;
  /** Optional: metadata of the currently displayed cached snapshot */
  cacheInfo?: GuardrailCacheInfo | null;
  /** Optional: explicit cloud refresh handler (skips cache and re-fetches from Firestore) */
  onRefreshFromCloud?: (startDate: string, endDate: string) => Promise<void> | void;
  /** Optional: clears cached entries for this report */
  onClearCache?: () => Promise<void> | void;
  targetEntityLabel?: string;
  locationName?: string | null;
  presets?: DateRangePreset[];
  className?: string;
  disabled?: boolean;
}

export const DateRangeQueryGuardrail: React.FC<DateRangeQueryGuardrailProps> = ({
  title = 'DATE RANGE QUERY GUARDRAIL',
  badgeLabel = 'Firestore Cost Protection',
  description = 'Filter data by date range. Before running the query, the system checks browser cache first and calculates exact matching document reads only when fetching new data.',
  startDate,
  endDate,
  onStartDateChange,
  onEndDateChange,
  onApplyQuery,
  onReset,
  isQueryApplied = false,
  activeLoadedRange,
  calculateDocCount,
  onCheckCache,
  cacheInfo,
  onRefreshFromCloud,
  onClearCache,
  targetEntityLabel = 'documents',
  locationName,
  presets,
  className = '',
  disabled = false
}) => {
  const [isCalculating, setIsCalculating] = useState(false);
  const [exactReadCount, setExactReadCount] = useState<number | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [isClearingCache, setIsClearingCache] = useState(false);
  const [isForceRefresh, setIsForceRefresh] = useState(false);
  const [lastAppliedRange, setLastAppliedRange] = useState<{ start: string; end: string } | null>(null);

  // Sync internal tracking if isQueryApplied is reset
  useEffect(() => {
    if (!isQueryApplied && !activeLoadedRange) {
      setLastAppliedRange(null);
    }
  }, [isQueryApplied, activeLoadedRange]);

  const currentActiveRange = activeLoadedRange || (isQueryApplied ? lastAppliedRange : null);
  const isAlreadyDisplayed = !!(
    currentActiveRange &&
    currentActiveRange.start === startDate &&
    currentActiveRange.end === endDate
  );

  const defaultPresets: DateRangePreset[] = [
    { label: 'Today', key: 'today' },
    { label: 'This Month', key: 'this_month' },
    { label: 'Last 30 Days', key: 'last_30_days' }
  ];

  const activePresets = presets || defaultPresets;

  const handleApplyPreset = async (preset: DateRangePreset) => {
    const now = new Date();
    let s = '';
    let e = format(now, 'yyyy-MM-dd');

    if (preset.getRange) {
      const range = preset.getRange();
      s = range.start;
      e = range.end;
    } else if (preset.key === 'today') {
      s = format(now, 'yyyy-MM-dd');
      e = format(now, 'yyyy-MM-dd');
    } else if (preset.key === 'yesterday') {
      s = format(subDays(now, 1), 'yyyy-MM-dd');
      e = format(subDays(now, 1), 'yyyy-MM-dd');
    } else if (preset.key === 'this_month') {
      s = format(startOfMonth(now), 'yyyy-MM-dd');
      e = format(now, 'yyyy-MM-dd');
    } else if (preset.key === 'last_month') {
      s = format(startOfMonth(subMonths(now, 1)), 'yyyy-MM-dd');
      e = format(endOfMonth(subMonths(now, 1)), 'yyyy-MM-dd');
    } else if (preset.key === 'last_7_days' || preset.key === '7days') {
      s = format(subDays(now, 7), 'yyyy-MM-dd');
      e = format(now, 'yyyy-MM-dd');
    } else if (preset.key === 'last_30_days' || preset.key === '30days') {
      s = format(subDays(now, 30), 'yyyy-MM-dd');
      e = format(now, 'yyyy-MM-dd');
    } else if (preset.key === 'this_year') {
      s = format(startOfYear(now), 'yyyy-MM-dd');
      e = format(now, 'yyyy-MM-dd');
    } else {
      s = format(subDays(now, 30), 'yyyy-MM-dd');
      e = format(now, 'yyyy-MM-dd');
    }

    onStartDateChange(s);
    onEndDateChange(e);
    await triggerCountEstimation(s, e, false);
  };

  const triggerCountEstimation = async (sDate: string, eDate: string, forceRefresh: boolean) => {
    if (!sDate || !eDate) {
      toast.error('Please enter both Start Date and To Date');
      return;
    }

    if (new Date(sDate) > new Date(eDate)) {
      toast.error('Start Date cannot be later than To Date');
      return;
    }

    // Check browser cache first unless user explicitly clicked Refresh from Cloud
    if (!forceRefresh && onCheckCache) {
      try {
        const hit = await onCheckCache(sDate, eDate);
        if (hit) {
          setLastAppliedRange({ start: sDate, end: eDate });
          toast.success(`Loaded from browser cache (${sDate} to ${eDate}) — 0 Firestore reads`);
          return;
        }
      } catch (cacheErr) {
        console.warn('Cache check failed, proceeding to Firestore estimate:', cacheErr);
      }
    }

    const isTargetAlreadyLoaded = !!(
      currentActiveRange &&
      currentActiveRange.start === sDate &&
      currentActiveRange.end === eDate
    );

    if (isTargetAlreadyLoaded && !forceRefresh) {
      toast.info(`Data for ${sDate} to ${eDate} is currently displayed on your screen.`);
    }

    if (isReadQuotaLimitActive()) {
      toast.error('Daily read threshold reached — only saved browser cache can be loaded right now.');
      return;
    }

    setIsForceRefresh(forceRefresh);
    setIsCalculating(true);
    try {
      const count = await calculateDocCount(sDate, eDate);
      setExactReadCount(count);
      setShowModal(true);
    } catch (error: any) {
      if (isReadQuotaError(error)) {
        markReadQuotaHit('Daily read threshold reached. Live reads are paused — saving using write-only mode.');
        toast.error('Firestore daily read threshold reached. Live reads are paused until reset or midnight Pacific.');
        setExactReadCount(null);
        setShowModal(false);
      } else {
        console.warn('Error estimating document reads, allowing direct query fallback:', error);
        toast.info('Read count estimation bypassed. You can confirm to execute the date range query directly.');
        setExactReadCount(null);
        setShowModal(true);
      }
    } finally {
      setIsCalculating(false);
    }
  };

  const handleEstimateClick = () => {
    triggerCountEstimation(startDate, endDate, false);
  };

  const handleRefreshClick = () => {
    const s = currentActiveRange?.start || startDate;
    const e = currentActiveRange?.end || endDate;
    onStartDateChange(s);
    onEndDateChange(e);
    triggerCountEstimation(s, e, true);
  };

  const handleConfirmQuery = async () => {
    setShowModal(false);
    try {
      if (isForceRefresh && onRefreshFromCloud) {
        await onRefreshFromCloud(startDate, endDate);
      } else {
        await onApplyQuery(startDate, endDate);
      }
      setLastAppliedRange({ start: startDate, end: endDate });
      const countStr = exactReadCount !== null ? `${exactReadCount.toLocaleString()} ` : '';
      toast.success(
        isForceRefresh
          ? `Refreshed ${countStr}${targetEntityLabel} for ${startDate} to ${endDate}`
          : `Loaded ${countStr}${targetEntityLabel} for ${startDate} to ${endDate}`
      );
    } catch (error: any) {
      console.error('Error executing date range query:', error);
      if (isReadQuotaError(error)) {
        markReadQuotaHit('Daily read threshold reached. Live reads are paused — saving using write-only mode.');
        toast.error('Firestore daily read threshold reached. Could not load new data right now.');
      } else {
        toast.error('Failed to load data for selected date range');
      }
    } finally {
      setIsForceRefresh(false);
    }
  };

  const handleConfirmClearCache = async () => {
    if (!onClearCache) return;
    setIsClearingCache(true);
    try {
      await onClearCache();
      setLastAppliedRange(null);
      setShowClearConfirm(false);
      toast.success('Browser cache cleared for this report');
    } catch (err) {
      console.error('Failed to clear cache:', err);
      toast.error('Failed to clear cache');
    } finally {
      setIsClearingCache(false);
    }
  };

  const handleInternalReset = () => {
    setLastAppliedRange(null);
    if (onReset) {
      onReset();
    }
  };

  const cachedTimeLabel = cacheInfo?.savedAt ? formatCacheTimestamp(cacheInfo.savedAt) : '';
  const showRefreshAction = !!(onRefreshFromCloud && (cacheInfo || isAlreadyDisplayed));

  return (
    <div className={`space-y-4 ${className}`}>
      <Card className="w-full border border-slate-200/80 shadow-xs bg-[#F4F7FC] rounded-md overflow-hidden">
        <CardContent className="p-4 sm:p-5">
          {/* Header Row */}
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Calendar className="w-4 h-4 text-amber-600 shrink-0" />
                <h4 className="text-xs sm:text-sm font-black text-slate-800 tracking-wider uppercase">
                  {title}
                </h4>
                <Badge variant="outline" className="text-[10px] font-bold bg-amber-100/80 text-amber-900 border-amber-200/80 px-2 py-0.5 rounded-sm">
                  {badgeLabel}
                </Badge>
                {locationName && locationName !== 'all' && locationName !== 'All Locations' && (
                  <Badge variant="outline" className="text-[10px] font-bold bg-blue-50 text-blue-800 border-blue-200 px-2 py-0.5 rounded-sm flex items-center gap-1">
                    <MapPin className="w-2.5 h-2.5 text-blue-600" />
                    Location: {locationName}
                  </Badge>
                )}
                {cacheInfo && (
                  <Badge variant="outline" className="text-[10px] font-bold bg-sky-50 text-sky-900 border-sky-200 px-2 py-0.5 rounded-sm flex items-center gap-1">
                    <HardDrive className="w-2.5 h-2.5 text-sky-600" />
                    Cached{cachedTimeLabel ? ` · ${cachedTimeLabel}` : ''} · 0 Reads
                  </Badge>
                )}
                {isAlreadyDisplayed && !cacheInfo && (
                  <Badge variant="outline" className="text-[10px] font-bold bg-emerald-100 text-emerald-800 border-emerald-300 px-2 py-0.5 rounded-sm flex items-center gap-1">
                    <CheckCircle2 className="w-2.5 h-2.5" />
                    Currently Displayed
                  </Badge>
                )}
              </div>
              <p className="text-[11px] sm:text-xs text-slate-500 leading-relaxed max-w-3xl">
                {description}
              </p>
            </div>

            {/* Quick Presets */}
            {activePresets.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mr-1">Presets:</span>
                {activePresets.map((p) => (
                  <Button
                    key={p.key}
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={disabled || isCalculating}
                    onClick={() => handleApplyPreset(p)}
                    className="h-7 text-[11px] font-medium px-2.5 py-0 bg-white hover:bg-slate-100 border-slate-200 text-slate-700 rounded-sm transition-colors"
                  >
                    {p.label}
                  </Button>
                ))}
              </div>
            )}
          </div>

          {/* Date Controls & Action Row */}
          <div className="mt-3.5 pt-3.5 border-t border-slate-200/70 flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
            <div className="grid grid-cols-2 sm:flex items-center gap-3 w-full lg:w-auto">
              <div className="space-y-1 w-full sm:w-40">
                <Label className="text-[10px] font-black uppercase tracking-wider text-slate-500">From Date</Label>
                <Input
                  type="date"
                  value={startDate}
                  disabled={disabled || isCalculating}
                  onChange={(e) => onStartDateChange(e.target.value)}
                  className="h-8 text-xs font-semibold bg-white border-slate-200 text-slate-800 rounded-sm focus:ring-1 focus:ring-emerald-500"
                />
              </div>
              <div className="space-y-1 w-full sm:w-40">
                <Label className="text-[10px] font-black uppercase tracking-wider text-slate-500">To Date</Label>
                <Input
                  type="date"
                  value={endDate}
                  disabled={disabled || isCalculating}
                  onChange={(e) => onEndDateChange(e.target.value)}
                  className="h-8 text-xs font-semibold bg-white border-slate-200 text-slate-800 rounded-sm focus:ring-1 focus:ring-emerald-500"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto justify-end lg:ml-auto">
              <Button
                type="button"
                size="sm"
                disabled={disabled || isCalculating}
                onClick={handleEstimateClick}
                className="h-8 text-xs font-bold bg-[#137a43] hover:bg-[#0f6838] text-white rounded-sm gap-1.5 shadow-xs px-3.5 transition-colors"
              >
                {isCalculating && !isForceRefresh ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Calculating Reads...
                  </>
                ) : (
                  <>
                    <Calculator className="w-3.5 h-3.5 text-amber-300" />
                    Estimate Read Cost & Query
                  </>
                )}
              </Button>

              {showRefreshAction && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={disabled || isCalculating}
                  onClick={handleRefreshClick}
                  className="h-8 text-xs font-bold text-blue-700 hover:bg-blue-50 border-blue-200 rounded-sm gap-1.5 px-3 bg-white"
                >
                  {isCalculating && isForceRefresh ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Checking...
                    </>
                  ) : (
                    <>
                      <RefreshCw className="w-3.5 h-3.5" />
                      Refresh from Cloud
                    </>
                  )}
                </Button>
              )}

              {onClearCache && cacheInfo && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={disabled || isCalculating}
                  onClick={() => setShowClearConfirm(true)}
                  className="h-8 text-xs font-bold text-rose-700 hover:bg-rose-50 border-rose-200 rounded-sm gap-1.5 px-3 bg-white"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear Cache
                </Button>
              )}

              {isQueryApplied && onReset && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={disabled || isCalculating}
                  onClick={handleInternalReset}
                  className="h-8 text-xs font-bold text-slate-600 hover:bg-slate-100 border-slate-200 rounded-sm gap-1 px-3 bg-white"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-slate-500" />
                  Reset to Default
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Firestore Guardrail Read Confirmation Modal */}
      <Dialog open={showModal} onOpenChange={(open) => { setShowModal(open); if (!open) setIsForceRefresh(false); }}>
        <DialogContent className="sm:max-w-md rounded-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-slate-900 text-base font-bold">
              {isForceRefresh || isAlreadyDisplayed ? (
                <>
                  <Info className="w-5 h-5 text-blue-600 shrink-0" />
                  {isForceRefresh ? 'Refresh Data from Cloud' : 'Data Already Displayed'}
                </>
              ) : (
                <>
                  <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0" />
                  Confirm Firestore Database Query
                </>
              )}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-600 pt-2 leading-relaxed">
              {isForceRefresh
                ? 'Refreshing will bypass your saved browser cache and pull fresh matching records once from Firestore, then update your cache.'
                : isAlreadyDisplayed
                  ? 'The records for this date range are already loaded and visible on your screen. You can proceed if you want to force a refresh from the cloud.'
                  : exactReadCount !== null
                    ? 'Before running this query, the system calculated the exact document count for your selected date range. Loaded results will be cached in your browser so revisiting costs 0 reads.'
                    : 'Document count pre-calculation was bypassed. You can confirm to execute the date range query directly.'}
            </DialogDescription>
          </DialogHeader>

          {(isForceRefresh || isAlreadyDisplayed) && (
            <div className="p-3 bg-blue-50 border border-blue-200/80 rounded-md flex items-start gap-2.5 text-blue-900">
              <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
              <div className="space-y-0.5 text-xs">
                <p className="font-bold">Manual Refresh Notice</p>
                <p className="text-[11px] text-blue-700 leading-normal">
                  Proceeding will re-fetch <strong>{startDate}</strong> &rarr; <strong>{endDate}</strong> from Firestore and save the fresh snapshot to your browser cache.
                </p>
              </div>
            </div>
          )}

          <div className="bg-slate-50 p-3.5 rounded-md border border-slate-200 my-1 space-y-2.5">
            {locationName && locationName !== 'all' && locationName !== 'All Locations' && (
              <div className="flex items-center justify-between text-xs border-b border-slate-200/60 pb-2">
                <span className="text-slate-500 font-medium">Target Location:</span>
                <span className="font-bold text-blue-700 flex items-center gap-1">
                  <MapPin className="w-3 h-3 text-blue-600" />
                  {locationName}
                </span>
              </div>
            )}

            <div className="flex items-center justify-between text-xs border-b border-slate-200/60 pb-2">
              <span className="text-slate-500 font-medium">Selected Date Range:</span>
              <span className="font-bold font-mono text-slate-800">
                {startDate} &rarr; {endDate}
              </span>
            </div>

            <div className="flex items-center justify-between text-xs border-b border-slate-200/60 pb-2">
              <span className="text-slate-500 font-medium">Matching {targetEntityLabel}:</span>
              <span className="font-bold text-slate-800">
                {exactReadCount !== null ? `${exactReadCount.toLocaleString()} records` : 'Direct Query'}
              </span>
            </div>

            <div className="flex items-center justify-between text-xs pt-0.5">
              <span className="font-bold text-slate-700">Estimated Firestore Reads:</span>
              <Badge className="font-mono text-xs font-black bg-amber-100 text-amber-900 border-amber-300 px-2 py-0.5 rounded-sm">
                {exactReadCount !== null ? `${exactReadCount.toLocaleString()} Reads` : 'On-Demand'}
              </Badge>
            </div>
          </div>

          <p className="text-[11px] text-slate-500 leading-normal">
            {exactReadCount !== null
              ? `Proceeding will perform approximately ${exactReadCount.toLocaleString()} document reads ${locationName && locationName !== 'all' && locationName !== 'All Locations' ? `for ${locationName}` : ''} and store them locally so future visits cost 0 reads.`
              : `Proceeding will load matching ${targetEntityLabel} ${locationName && locationName !== 'all' && locationName !== 'All Locations' ? `for ${locationName}` : ''} and save them locally.`}
          </p>

          <DialogFooter className="gap-2 sm:gap-0 pt-3 border-t border-slate-100">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => { setShowModal(false); setIsForceRefresh(false); }}
              className="text-xs font-bold rounded-sm"
            >
              {isForceRefresh || isAlreadyDisplayed ? 'Keep Cached View' : 'Cancel'}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={handleConfirmQuery}
              className={`text-xs font-bold gap-1.5 rounded-sm ${
                isForceRefresh || isAlreadyDisplayed
                  ? 'bg-blue-600 hover:bg-blue-700 text-white'
                  : 'bg-[#137a43] hover:bg-[#0f6838] text-white'
              }`}
            >
              {isForceRefresh || isAlreadyDisplayed ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5" />
                  Refresh Anyway {exactReadCount !== null ? `(${exactReadCount.toLocaleString()} Reads)` : ''}
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Confirm & Load Data {exactReadCount !== null ? `(${exactReadCount.toLocaleString()} Documents)` : ''}
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Clear Cache Confirmation Modal */}
      <Dialog open={showClearConfirm} onOpenChange={setShowClearConfirm}>
        <DialogContent className="sm:max-w-sm rounded-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-slate-900 text-base font-bold">
              <Trash2 className="w-4 h-4 text-rose-600" />
              Clear Browser Cache?
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-600 pt-1.5 leading-relaxed">
              This removes all saved date ranges stored in your browser for this report. Other cached reports will not be affected. Loading data again will read from Firestore.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0 pt-2 border-t border-slate-100">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isClearingCache}
              onClick={() => setShowClearConfirm(false)}
              className="text-xs font-bold rounded-sm"
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={isClearingCache}
              onClick={handleConfirmClearCache}
              className="text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white gap-1.5 rounded-sm"
            >
              {isClearingCache ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
              Clear Cache
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};


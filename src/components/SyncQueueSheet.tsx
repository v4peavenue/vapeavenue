import React, { useState } from 'react';
import {
  CloudOff,
  RefreshCw,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ShieldAlert,
  Play,
  Loader2,
  MonitorSmartphone,
  MapPin,
  User as UserIcon,
} from 'lucide-react';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  DbUploadStatus,
  QueuedTransaction,
  clearReadQuotaLimit,
  formatTxTypeLabel,
  processSyncQueue,
  removeQueuedTransaction,
  syncSingleQueuedItem,
} from '@/lib/syncQueue';
import { useSettings } from '@/contexts/SettingsContext';
import { cn } from '@/lib/utils';
import type { RemotePendingDevice } from '@/hooks/useRemotePendingSync';

interface SyncQueueSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: QueuedTransaction[];
  syncing: boolean;
  isOnline: boolean;
  dbStatus?: DbUploadStatus;
  isAdmin?: boolean;
  remoteDevices?: RemotePendingDevice[];
}

export const SyncQueueSheet: React.FC<SyncQueueSheetProps> = ({
  open,
  onOpenChange,
  items,
  syncing,
  isOnline,
  dbStatus,
  isAdmin = false,
  remoteDevices = [],
}) => {
  const { settings } = useSettings();
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [busyItemId, setBusyItemId] = useState<string | null>(null);

  const errorCount = items.filter((i) => i.status === 'error').length;
  const totalAmount = items.reduce((sum, i) => sum + (Number(i.amount) || 0), 0);

  const handleSyncAll = async () => {
    await processSyncQueue({ manual: true });
  };

  const handleSyncOne = async (id: string) => {
    setBusyItemId(id);
    try {
      await syncSingleQueuedItem(id);
    } finally {
      setBusyItemId(null);
    }
  };

  const handleRemoveOne = async (id: string) => {
    setBusyItemId(id);
    try {
      await removeQueuedTransaction(id);
      setConfirmRemoveId(null);
    } finally {
      setBusyItemId(null);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-md bg-[#F8FAFC] border-l border-slate-200 p-0 flex flex-col"
      >
        <SheetHeader className="px-5 pt-5 pb-4 bg-[#1A2B4B] text-white border-b border-white/10">
          <div className="flex items-center justify-between gap-2 pr-6">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-md bg-amber-500/20 border border-amber-400/30 flex items-center justify-center text-amber-300">
                <CloudOff className="w-4 h-4" />
              </div>
              <div>
                <SheetTitle className="text-base font-bold text-white leading-tight">
                  Pending Sync Queue
                </SheetTitle>
                <SheetDescription className="text-[11px] text-slate-300 mt-0.5">
                  Transactions saved locally on this device
                </SheetDescription>
              </div>
            </div>
          </div>
        </SheetHeader>

        <div
          className={cn(
            'px-5 py-2.5 border-b flex items-center justify-between gap-2.5 text-[11px] font-bold',
            dbStatus?.state === 'quota'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : !isOnline || dbStatus?.state === 'offline'
                ? 'bg-amber-50 border-amber-200 text-amber-800'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          )}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              className={cn(
                'w-2.5 h-2.5 rounded-full shrink-0',
                dbStatus?.state === 'quota'
                  ? 'bg-rose-500 animate-pulse'
                  : !isOnline || dbStatus?.state === 'offline'
                    ? 'bg-amber-500'
                    : 'bg-emerald-500'
              )}
            />
            <span className="leading-snug">
              {dbStatus?.readQuotaHitAt
                ? 'Read threshold reached — live checkout reads paused (write-only mode active)'
                : dbStatus?.state === 'quota'
                  ? 'Database limit reached — new entries save locally until you upload them'
                  : !isOnline || dbStatus?.state === 'offline'
                    ? 'Offline — new entries save locally until reconnected'
                    : 'Database ready — click Upload Now to send saved entries'}
            </span>
          </div>
          {dbStatus?.readQuotaHitAt && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => clearReadQuotaLimit()}
              className="h-6 px-2 text-[10px] font-bold border-rose-300 bg-white text-rose-700 hover:bg-rose-100 shrink-0"
            >
              Reset
            </Button>
          )}
        </div>

        <div className="px-5 py-3 bg-amber-50/70 border-b border-amber-200 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <p className="text-[11px] leading-snug text-amber-900 font-medium">
            Pending items stay safely on this device until you upload them.{' '}
            <span className="font-bold">Do not clear browser data</span> before uploading.
          </p>
        </div>

        <div className="px-5 py-3 border-b border-slate-200 bg-white flex items-center justify-between gap-3">
          <div className="flex items-center gap-4 text-xs">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Waiting
              </p>
              <p className="font-black text-slate-900 tabular-nums text-sm">{items.length}</p>
            </div>
            {errorCount > 0 && (
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-rose-500">
                  Paused
                </p>
                <p className="font-black text-rose-600 tabular-nums text-sm">{errorCount}</p>
              </div>
            )}
            {totalAmount > 0 && (
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Total Value
                </p>
                <p className="font-black text-[#1A2B4B] tabular-nums text-sm">
                  {settings.currency}
                  {totalAmount.toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </p>
              </div>
            )}
          </div>

          <Button
            size="sm"
            onClick={handleSyncAll}
            disabled={syncing || items.length === 0 || !isOnline}
            className="h-8 rounded-md bg-[#1A2B4B] hover:bg-[#14223B] text-white text-xs font-bold gap-1.5 px-3"
          >
            {syncing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            Upload Now
          </Button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2.5">
          {items.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center py-12 px-6">
              <div className="w-12 h-12 rounded-md bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-600 mb-3">
                <CheckCircle2 className="w-6 h-6" />
              </div>
              <p className="text-sm font-bold text-slate-800">All transactions are synced</p>
              <p className="text-xs text-slate-500 mt-1">
                New entries will automatically queue here if the database reaches its daily limit or your connection drops.
              </p>
            </div>
          ) : (
            items.map((item) => {
              const isBusy = syncing || busyItemId === item.id || item.status === 'syncing';
              const createdLabel = (() => {
                try {
                  return new Date(item.createdAt).toLocaleString(undefined, {
                    month: 'short',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit',
                  });
                } catch {
                  return '';
                }
              })();

              return (
                <div
                  key={item.id}
                  className={cn(
                    'bg-white border rounded-md p-3 shadow-xs transition-colors',
                    item.status === 'error' ? 'border-rose-200' : 'border-slate-200'
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap mb-1">
                        <Badge
                          variant="outline"
                          className="rounded-sm text-[10px] font-bold px-1.5 py-0 h-5 bg-slate-100 text-slate-700 border-slate-200"
                        >
                          {formatTxTypeLabel(item.txType)}
                        </Badge>
                        {item.mode === 'live_action' ? (
                          <Badge
                            variant="outline"
                            className="rounded-sm text-[10px] font-bold px-1.5 py-0 h-5 bg-amber-50 text-amber-800 border-amber-200"
                          >
                            Live Check
                          </Badge>
                        ) : (
                          <Badge
                            variant="outline"
                            className="rounded-sm text-[10px] font-bold px-1.5 py-0 h-5 bg-emerald-50 text-emerald-700 border-emerald-200"
                          >
                            Direct Sync
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs font-bold text-slate-900 truncate">{item.title}</p>
                      <p className="text-[11px] text-slate-600 line-clamp-2 mt-0.5">{item.summary}</p>
                    </div>

                    {typeof item.amount === 'number' && item.amount > 0 && (
                      <div className="text-right shrink-0">
                        <p className="text-xs font-black text-[#1A2B4B] tabular-nums">
                          {settings.currency}
                          {item.amount.toLocaleString(undefined, {
                            minimumFractionDigits: 2,
                            maximumFractionDigits: 2,
                          })}
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="mt-2 flex items-center justify-between gap-2 text-[10px] text-slate-500 border-t border-slate-100 pt-2">
                    <div className="flex items-center gap-2 min-w-0 truncate">
                      <span className="inline-flex items-center gap-1 shrink-0">
                        <Clock className="w-3 h-3" />
                        {createdLabel}
                      </span>
                      {item.locationName && (
                        <span className="truncate font-semibold text-slate-600">
                          • {item.locationName}
                        </span>
                      )}
                    </div>
                    <span
                      className={cn(
                        'font-bold uppercase tracking-wider shrink-0',
                        item.status === 'syncing'
                          ? 'text-blue-600'
                          : item.status === 'error'
                            ? 'text-rose-600'
                            : 'text-amber-600'
                      )}
                    >
                      {item.status === 'syncing'
                        ? 'Syncing'
                        : item.status === 'error'
                          ? 'Paused'
                          : 'Waiting'}
                    </span>
                  </div>

                  {item.lastError && (
                    <div className="mt-2 rounded-sm bg-rose-50 border border-rose-200 px-2 py-1.5 flex items-start gap-1.5">
                      <ShieldAlert className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
                      <p className="text-[10px] leading-snug text-rose-800">{item.lastError}</p>
                    </div>
                  )}

                  <div className="mt-2 flex items-center justify-end gap-1.5">
                    {confirmRemoveId === item.id ? (
                      <>
                        <span className="text-[10px] text-rose-700 font-semibold mr-auto">
                          Remove unsynced entry?
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2 text-[10px] rounded-sm text-slate-600"
                          onClick={() => setConfirmRemoveId(null)}
                          disabled={isBusy}
                        >
                          Cancel
                        </Button>
                        <Button
                          size="sm"
                          className="h-6 px-2 text-[10px] rounded-sm bg-rose-600 hover:bg-rose-700 text-white"
                          onClick={() => handleRemoveOne(item.id)}
                          disabled={isBusy}
                        >
                          Delete
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-6 px-2 text-[10px] font-bold rounded-sm border-slate-200 text-slate-700 gap-1"
                          onClick={() => handleSyncOne(item.id)}
                          disabled={isBusy || !isOnline}
                        >
                          {isBusy ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Play className="w-2.5 h-2.5" />
                          )}
                          Sync
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2 text-[10px] font-bold rounded-sm text-rose-600 hover:text-rose-700 hover:bg-rose-50 gap-1"
                          onClick={() => setConfirmRemoveId(item.id)}
                          disabled={isBusy}
                        >
                          <Trash2 className="w-3 h-3" />
                          Remove
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}

          {/* Admin-only cross-device visibility */}
          {isAdmin && (
            <div className="pt-3 mt-3 border-t border-slate-200 space-y-2">
              <div className="flex items-center justify-between gap-2 px-0.5">
                <div className="flex items-center gap-1.5">
                  <MonitorSmartphone className="w-3.5 h-3.5 text-[#1A2B4B]" />
                  <span className="text-[11px] font-black uppercase tracking-wider text-[#1A2B4B]">
                    Other Devices / Users
                  </span>
                </div>
                <Badge
                  variant="outline"
                  className={cn(
                    'rounded-sm text-[10px] font-bold px-1.5 py-0 h-5',
                    remoteDevices.length > 0
                      ? 'bg-rose-50 text-rose-700 border-rose-200'
                      : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  )}
                >
                  {remoteDevices.length > 0 ? `${remoteDevices.length} Waiting` : 'All Clear'}
                </Badge>
              </div>

              {remoteDevices.length === 0 ? (
                <div className="rounded-md bg-white border border-slate-200 px-3 py-2.5 text-[11px] text-slate-500">
                  No other devices have reported pending uploads. Note: devices that are completely offline or hit write limits will report in once they reconnect.
                </div>
              ) : (
                remoteDevices.map((dev) => {
                  const reportedAt = (() => {
                    if (!dev.updatedAt) return '';
                    try {
                      return new Date(dev.updatedAt).toLocaleString(undefined, {
                        month: 'short',
                        day: 'numeric',
                        hour: 'numeric',
                        minute: '2-digit',
                      });
                    } catch {
                      return '';
                    }
                  })();
                  return (
                    <div
                      key={dev.key}
                      className="bg-white border border-rose-200 rounded-md p-3 shadow-xs space-y-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-xs font-black text-slate-900">
                            <UserIcon className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                            <span className="truncate">{dev.userName}</span>
                          </div>
                          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 mt-0.5">
                            <MapPin className="w-3 h-3 text-amber-600 shrink-0" />
                            <span className="truncate">
                              {dev.branchNames.length > 0 ? dev.branchNames.join(', ') : 'Unspecified branch'}
                            </span>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-xs font-black text-rose-700 tabular-nums">
                            {dev.count} item{dev.count === 1 ? '' : 's'}
                          </p>
                          {dev.totalAmount > 0 && (
                            <p className="text-[10px] font-bold text-slate-600 tabular-nums">
                              {settings.currency}
                              {dev.totalAmount.toLocaleString(undefined, {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              })}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center justify-between text-[10px] text-slate-500 border-t border-slate-100 pt-1.5">
                        <span className="truncate">{dev.reason}</span>
                        {reportedAt && <span className="shrink-0 ml-2">{reportedAt}</span>}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>

        <div className="px-4 py-2.5 bg-white border-t border-slate-200 text-[10px] text-slate-500 flex items-center justify-between">
          <span>Manual upload only • Clears locally once uploaded</span>
          <span className={cn('font-bold', isOnline ? 'text-emerald-600' : 'text-amber-600')}>
            {isOnline ? 'Online' : 'Offline'}
          </span>
        </div>
      </SheetContent>
    </Sheet>
  );
};

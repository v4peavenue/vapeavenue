import { useEffect, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { getLocalDeviceId } from '@/lib/syncQueue';

export interface RemotePendingDevice {
  key: string;
  userId: string;
  userName: string;
  userEmail: string;
  deviceId: string;
  count: number;
  totalAmount: number;
  branchNames: string[];
  reason: string;
  updatedAt: string;
  isCurrentDevice: boolean;
}

/**
 * Admin-only lightweight listener that shows which branches and users
 * currently have unsynced transactions saved locally on their devices.
 *
 * Uses the existing `users` collection (`where('hasPendingSync', '==', true)`)
 * so it returns 0 docs when everything is uploaded and requires no rules changes.
 */
export function useRemotePendingSync(enabled: boolean): {
  allDevices: RemotePendingDevice[];
  otherDevices: RemotePendingDevice[];
  totalPendingItems: number;
} {
  const [allDevices, setAllDevices] = useState<RemotePendingDevice[]>([]);

  useEffect(() => {
    if (!enabled) {
      setAllDevices([]);
      return;
    }

    const localDeviceId = getLocalDeviceId();
    const q = query(collection(db, 'users'), where('hasPendingSync', '==', true));

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const rows: RemotePendingDevice[] = [];

        snapshot.docs.forEach((docSnap) => {
          const data = docSnap.data() as any;
          const devicesMap = data?.pendingSyncDevices || {};

          Object.entries(devicesMap).forEach(([devId, info]: [string, any]) => {
            const count = Number(info?.count || 0);
            if (count <= 0) return;
            rows.push({
              key: `${docSnap.id}_${devId}`,
              userId: docSnap.id,
              userName: info?.userName || data?.name || data?.email || 'Staff',
              userEmail: data?.email || '',
              deviceId: devId,
              count,
              totalAmount: Number(info?.totalAmount || 0),
              branchNames: Array.isArray(info?.branchNames)
                ? info.branchNames.filter(Boolean)
                : info?.branchName
                  ? [info.branchName]
                  : [],
              reason: info?.reason || 'Saved locally (not yet uploaded)',
              updatedAt: info?.updatedAt || '',
              isCurrentDevice: devId === localDeviceId,
            });
          });
        });

        rows.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
        setAllDevices(rows);
      },
      (err) => {
        // Silently ignore quota/permission errors so admins aren't spammed with alerts
        console.warn('useRemotePendingSync listener paused:', err?.code || err);
      }
    );

    return () => {
      unsubscribe();
    };
  }, [enabled]);

  const otherDevices = allDevices.filter((d) => !d.isCurrentDevice);
  const totalPendingItems = otherDevices.reduce((sum, d) => sum + d.count, 0);

  return { allDevices, otherDevices, totalPendingItems };
}

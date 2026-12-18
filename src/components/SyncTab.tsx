"use client";

import { useShop } from "@/lib/client/use-shop";
import { Badge, Button, Card } from "./ui";

export function SyncTab() {
  const { snapshot, syncState, syncError, online, simulateOffline, setSimulateOffline, syncNow, store, m } = useShop();
  const queued = Object.entries(snapshot.pendingByType);

  return (
    <div className="space-y-4">
      <Card>
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{m.connection}</p>
            <p className="mt-1 flex items-center gap-2 text-lg font-bold">
              {online ? m.online : m.offline}
              {syncState === "syncing" || syncState === "error" ? (
                <Badge tone={syncState === "error" ? "amber" : "blue"}>{syncState === "error" ? m.syncProblem : m.syncing}</Badge>
              ) : null}
            </p>
          </div>
          <Button variant="primary" onClick={() => void syncNow()} disabled={syncState === "syncing"}>
            {m.syncNow}
          </Button>
        </div>
        {syncError ? <p className="mt-2 text-sm text-slate-600">{syncError}</p> : null}
        <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
          <div>
            <dt className="text-slate-500">{m.lastSync}</dt>
            <dd className="font-medium">{snapshot.lastSyncAt ? new Date(snapshot.lastSyncAt).toLocaleTimeString() : m.never}</dd>
          </div>
          <div>
            <dt className="text-slate-500">{m.device}</dt>
            <dd className="font-mono text-xs font-medium">{store.deviceId}</dd>
          </div>
        </dl>
      </Card>

      <Card>
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            className="mt-1 size-5 accent-emerald-700"
            checked={simulateOffline}
            onChange={(e) => setSimulateOffline(e.target.checked)}
          />
          <span>
            <span className="block text-sm font-semibold">{m.simulateOffline}</span>
            <span className="block text-sm text-slate-600">{m.simulateHint}</span>
          </span>
        </label>
      </Card>

      <Card>
        <h2 className="text-base font-bold">{m.queued}</h2>
        {queued.length === 0 ? (
          <p className="mt-2 text-sm text-slate-500">{m.nothingQueued}</p>
        ) : (
          <ul className="mt-2 space-y-1 text-sm">
            {queued.map(([type, count]) => (
              <li key={type} className="flex justify-between">
                <span className="font-mono text-xs">{type}</span>
                <span className="font-semibold">{count}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {snapshot.rejections.length > 0 ? (
        <Card className="ring-red-200">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-red-800">{m.rejectedTitle}</h2>
            <Button variant="ghost" onClick={() => void store.clearRejections()}>
              {m.dismiss}
            </Button>
          </div>
          <ul className="mt-2 space-y-1 text-sm">
            {snapshot.rejections.map((r) => (
              <li key={`${r.id}-${r.at}`}>
                <span className="font-mono text-xs">{r.opType}</span>: {r.reason}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Card>
        <h2 className="text-base font-bold">{m.howTitle}</h2>
        <p className="mt-2 text-sm text-slate-700">{m.howBody}</p>
      </Card>

      <Card>
        <h2 className="text-base font-bold text-red-800">{m.danger}</h2>
        <Button
          variant="danger"
          className="mt-2"
          onClick={() => {
            if (window.confirm(m.confirmReset)) void store.resetLocalData();
          }}
        >
          {m.reset}
        </Button>
      </Card>
    </div>
  );
}

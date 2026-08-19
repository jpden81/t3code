"use client";

import type { EnvironmentId, PreviewCredentialBrokerMetadata } from "@t3tools/contracts";
import { CableIcon, PencilIcon, PlusIcon, ShieldCheckIcon, Trash2Icon } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ensureLocalApi } from "~/localApi";
import { useEnvironments } from "~/state/environments";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";

const exactOrigin = (raw: string): string | null => {
  try {
    const url = new URL(raw);
    if (url.username || url.password) return null;
    if (url.protocol === "https:") return url.origin;
    if (
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]")
    ) {
      return url.origin;
    }
    return null;
  } catch {
    return null;
  }
};

export function PreviewCredentialBrokerSettings() {
  const { environments } = useEnvironments();
  const environmentOptions = useMemo(
    () => [...environments].toSorted((left, right) => left.label.localeCompare(right.label)),
    [environments],
  );
  const [selectedEnvironmentId, setSelectedEnvironmentId] = useState<EnvironmentId | null>(null);
  const [connection, setConnection] = useState<PreviewCredentialBrokerMetadata | null>(null);
  const [loading, setLoading] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [proxyUrl, setProxyUrl] = useState("");
  const [allowedOrigins, setAllowedOrigins] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [caCertificatePem, setCaCertificatePem] = useState("");
  const loadSequence = useRef(0);

  useEffect(() => {
    if (
      !environmentOptions.some((environment) => environment.environmentId === selectedEnvironmentId)
    ) {
      setSelectedEnvironmentId(environmentOptions[0]?.environmentId ?? null);
    }
  }, [environmentOptions, selectedEnvironmentId]);

  const selectedEnvironment = environmentOptions.find(
    (environment) => environment.environmentId === selectedEnvironmentId,
  );

  const load = useCallback(async () => {
    if (!selectedEnvironmentId || !window.desktopBridge?.previewCredentialBroker) return;
    const sequence = ++loadSequence.current;
    setLoading(true);
    setConnection(null);
    setStatus(null);
    try {
      const next = await window.desktopBridge.previewCredentialBroker.get({
        environmentId: selectedEnvironmentId,
      });
      if (sequence === loadSequence.current) setConnection(next);
    } catch {
      if (sequence === loadSequence.current) {
        setConnection(null);
        setStatus("The broker connection could not be read from this device.");
      }
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [selectedEnvironmentId]);

  useEffect(() => {
    void load();
    return () => {
      loadSequence.current += 1;
    };
  }, [load]);

  const resetForm = () => {
    setLabel("");
    setProxyUrl("");
    setAllowedOrigins("");
    setUsername("");
    setPassword("");
    setCaCertificatePem("");
    setStatus(null);
  };

  const beginEdit = () => {
    if (!connection) return;
    setLabel(connection.label);
    setProxyUrl(connection.proxyUrl);
    setAllowedOrigins(connection.allowedOrigins.join("\n"));
    setUsername("");
    setPassword("");
    setCaCertificatePem("");
    setStatus(null);
    setDialogOpen(true);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedEnvironmentId || !window.desktopBridge?.previewCredentialBroker) return;
    const origins = allowedOrigins
      .split(/[,\n]/)
      .map((origin) => origin.trim())
      .filter(Boolean)
      .map(exactOrigin);
    if (origins.length === 0 || origins.some((origin) => origin === null)) {
      setStatus("Allowed origins must be exact HTTPS origins, or explicit localhost origins.");
      return;
    }
    setSaving(true);
    setStatus(null);
    try {
      await window.desktopBridge.previewCredentialBroker.save({
        environmentId: selectedEnvironmentId,
        label,
        proxyUrl,
        allowedOrigins: [...new Set(origins as string[])],
        ...(username ? { username } : {}),
        ...(password ? { password } : {}),
        ...(caCertificatePem ? { caCertificatePem } : {}),
      });
      setDialogOpen(false);
      resetForm();
      await load();
    } catch {
      setStatus(
        "The broker could not be saved. Use a credential-free HTTPS endpoint, a valid root CA, and an unlocked operating-system vault.",
      );
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!connection || !window.desktopBridge?.previewCredentialBroker) return;
    const confirmed = await ensureLocalApi().dialogs.confirm(
      `Disconnect the preview credential broker “${connection.label}” from this device?`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    setStatus(null);
    try {
      await window.desktopBridge.previewCredentialBroker.remove({
        environmentId: connection.environmentId,
      });
      await load();
    } catch {
      setStatus("The broker connection could not be removed.");
    }
  };

  return (
    <div className="border-t border-border/60 px-3 py-4 sm:px-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="max-w-2xl space-y-1">
          <div className="flex items-center gap-2 text-sm font-medium">
            <CableIcon className="size-4 text-success" aria-hidden />
            Preview credential broker
            <Badge variant="outline">Experimental</Badge>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Connect this desktop&apos;s preview browser to an authenticated HTTPS credential proxy.
            Proxy authentication stays in the operating-system vault and is supplied only to an
            exact proxy challenge from the matching preview session.
          </p>
        </div>
        <Dialog
          open={dialogOpen}
          onOpenChange={(open) => {
            setDialogOpen(open);
            if (!open) resetForm();
          }}
        >
          {connection ? (
            <Button size="sm" variant="outline" onClick={beginEdit}>
              <PencilIcon className="size-3.5" aria-hidden />
              Edit broker
            </Button>
          ) : (
            <DialogTrigger
              render={<Button size="sm" variant="outline" disabled={!selectedEnvironmentId} />}
            >
              <PlusIcon className="size-3.5" aria-hidden />
              Connect broker
            </DialogTrigger>
          )}
          <DialogPopup className="max-w-xl">
            <form onSubmit={submit}>
              <DialogHeader>
                <DialogTitle>
                  {connection ? "Update credential broker" : "Connect credential broker"}
                </DialogTitle>
                <DialogDescription>
                  Authentication values go directly to the desktop vault. They are never sent to a
                  T3 server, coding agent, or browser renderer.
                </DialogDescription>
              </DialogHeader>
              <DialogPanel className="space-y-4">
                <div className="grid gap-1.5">
                  <Label htmlFor="broker-environment">T3 environment</Label>
                  <Input
                    id="broker-environment"
                    value={selectedEnvironment?.label ?? ""}
                    readOnly
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="broker-label">Connection name</Label>
                  <Input
                    id="broker-label"
                    value={label}
                    onChange={(event) => setLabel(event.target.value)}
                    placeholder="Agent Vault Dev"
                    required
                    autoComplete="off"
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="broker-url">HTTPS proxy endpoint</Label>
                  <Input
                    id="broker-url"
                    type="url"
                    value={proxyUrl}
                    onChange={(event) => setProxyUrl(event.target.value)}
                    placeholder="https://broker.example.net:14322"
                    required
                    autoComplete="off"
                  />
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    Do not include authentication in this URL. Agent Vault&apos;s plain-HTTP proxy
                    needs a trusted HTTPS transport wrapper before it can be connected here.
                  </p>
                </div>
                <div className="grid gap-1.5 sm:grid-cols-2 sm:gap-3">
                  <div className="grid gap-1.5">
                    <Label htmlFor="broker-username">Proxy username or token</Label>
                    <Input
                      id="broker-username"
                      type="password"
                      value={username}
                      onChange={(event) => setUsername(event.target.value)}
                      required={!connection}
                      autoComplete="new-password"
                      placeholder={connection ? "Leave blank to retain" : undefined}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="broker-password">Proxy password or scope</Label>
                    <Input
                      id="broker-password"
                      type="password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      required={!connection}
                      autoComplete="new-password"
                      placeholder={connection ? "Leave blank to retain" : undefined}
                    />
                  </div>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="broker-ca">Broker interception root CA</Label>
                  <Textarea
                    id="broker-ca"
                    value={caCertificatePem}
                    onChange={(event) => setCaCertificatePem(event.target.value)}
                    rows={5}
                    required={!connection}
                    autoComplete="off"
                    placeholder={
                      connection
                        ? "Leave blank to retain the pinned CA"
                        : "-----BEGIN CERTIFICATE-----"
                    }
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="broker-origins">Exact brokered origins</Label>
                  <Textarea
                    id="broker-origins"
                    value={allowedOrigins}
                    onChange={(event) => setAllowedOrigins(event.target.value)}
                    rows={3}
                    placeholder={"https://dev.example.com\nhttps://identity.example.com"}
                    required
                  />
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    T3 answers proxy authentication only for these exact request origins. Configure
                    the broker itself to deny unmatched hosts as a second boundary.
                  </p>
                </div>
                {status ? (
                  <p className="text-xs text-destructive" role="alert">
                    {status}
                  </p>
                ) : null}
              </DialogPanel>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving ? "Saving…" : connection ? "Save changes" : "Connect broker"}
                </Button>
              </DialogFooter>
            </form>
          </DialogPopup>
        </Dialog>
      </div>

      <div className="mt-4 grid gap-2 sm:grid-cols-[minmax(0,16rem)_1fr]">
        <Select
          value={selectedEnvironmentId}
          onValueChange={(value) => value && setSelectedEnvironmentId(value as EnvironmentId)}
        >
          <SelectTrigger aria-label="Credential broker environment">
            <SelectValue>{selectedEnvironment?.label ?? "Select an environment"}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {environmentOptions.map((environment) => (
              <SelectItem key={environment.environmentId} value={environment.environmentId}>
                {environment.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <p className="self-center text-[11px] text-muted-foreground">
          Broker routing applies to preview sessions hosted for this environment on this desktop.
        </p>
      </div>

      <div className="mt-3">
        {loading ? (
          <p className="text-xs text-muted-foreground">Reading broker connection…</p>
        ) : null}
        {!loading && connection ? (
          <div className="flex items-start justify-between gap-3 rounded-lg border border-border/60 bg-muted/15 px-3 py-2.5">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <ShieldCheckIcon className="size-3.5 text-success" aria-hidden />
                <span className="truncate text-xs font-medium">{connection.label}</span>
                <Badge variant="outline">Connected</Badge>
              </div>
              <p className="mt-1 truncate text-[11px] text-muted-foreground">
                {connection.proxyUrl}
              </p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {connection.allowedOrigins.length} brokered{" "}
                {connection.allowedOrigins.length === 1 ? "origin" : "origins"} · CA{" "}
                {connection.caFingerprint256.slice(0, 16)}…
              </p>
            </div>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={`Disconnect ${connection.label}`}
              onClick={() => void remove()}
            >
              <Trash2Icon className="size-3.5 text-muted-foreground" aria-hidden />
            </Button>
          </div>
        ) : null}
        {!loading && !connection ? (
          <div className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-center">
            <CableIcon className="mx-auto mb-2 size-4 text-muted-foreground" aria-hidden />
            <p className="text-xs font-medium">No broker connected</p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              Native browser credential profiles continue to work without a broker.
            </p>
          </div>
        ) : null}
        {status && !dialogOpen ? (
          <p className="mt-2 text-xs text-destructive" role="alert">
            {status}
          </p>
        ) : null}
      </div>
    </div>
  );
}

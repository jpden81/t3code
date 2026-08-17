"use client";

import type {
  BrowserCredentialEnvironment,
  BrowserCredentialProfileMetadata,
} from "@t3tools/contracts";
import { KeyRoundIcon, PencilIcon, PlusIcon, ShieldCheckIcon, Trash2Icon } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";

import { ensureLocalApi } from "~/localApi";
import { useProjects } from "~/state/entities";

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

const projectKey = (environmentId: string, projectId: string) =>
  `${environmentId}\u0000${projectId}`;

const environmentLabel = (environment: BrowserCredentialEnvironment) =>
  environment === "development" ? "Development" : "Staging";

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

export function BrowserCredentialProfilesSettings() {
  const projects = useProjects();
  const projectOptions = useMemo(
    () => [...projects].sort((left, right) => left.title.localeCompare(right.title)),
    [projects],
  );
  const [selectedProjectKey, setSelectedProjectKey] = useState("");
  const [profiles, setProfiles] = useState<readonly BrowserCredentialProfileMetadata[]>([]);
  const [loading, setLoading] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingProfile, setEditingProfile] = useState<BrowserCredentialProfileMetadata | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [loginUrl, setLoginUrl] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [secretUrl, setSecretUrl] = useState("");
  const [allowedOrigins, setAllowedOrigins] = useState("");
  const [environment, setEnvironment] = useState<BrowserCredentialEnvironment>("development");

  useEffect(() => {
    if (!selectedProjectKey && projectOptions[0]) {
      setSelectedProjectKey(projectKey(projectOptions[0].environmentId, projectOptions[0].id));
    }
  }, [projectOptions, selectedProjectKey]);

  const selectedProject = projectOptions.find(
    (project) => projectKey(project.environmentId, project.id) === selectedProjectKey,
  );

  const loadProfiles = async () => {
    if (!selectedProject || !window.desktopBridge?.browserCredentials) return;
    setLoading(true);
    setStatus(null);
    try {
      setProfiles(
        await window.desktopBridge.browserCredentials.list({
          environmentId: selectedProject.environmentId,
          projectId: selectedProject.id,
        }),
      );
    } catch {
      setProfiles([]);
      setStatus("Credential profiles could not be read from this device.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadProfiles();
    // The selected canonical project is the reload boundary.
  }, [selectedProjectKey]);

  const resetSecretForm = () => {
    setLabel("");
    setLoginUrl("");
    setUsername("");
    setPassword("");
    setSecretUrl("");
    setAllowedOrigins("");
    setEnvironment("development");
    setEditingProfile(null);
    setStatus(null);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedProject || !window.desktopBridge?.browserCredentials) return;
    const parsedOrigins = allowedOrigins
      .split(/[,\n]/)
      .map((origin) => origin.trim())
      .filter(Boolean)
      .map(exactOrigin);
    if (parsedOrigins.some((origin) => origin === null)) {
      setStatus("Allowed origins must be exact HTTPS origins, or explicit localhost origins.");
      return;
    }
    const origins = [...new Set(parsedOrigins as string[])];
    const loginOrigin = exactOrigin(loginUrl);
    if (!loginOrigin || !origins.includes(loginOrigin)) {
      setStatus("Allowed origins must include the exact sign-in origin.");
      return;
    }
    setSaving(true);
    setStatus(null);
    try {
      await window.desktopBridge.browserCredentials.save({
        ...(editingProfile ? { id: editingProfile.id } : {}),
        environmentId: selectedProject.environmentId,
        projectId: selectedProject.id,
        label,
        environment,
        loginUrl,
        ...(username.trim() ? { username: username.trim() } : {}),
        allowedOrigins: origins,
        consent: "always-for-project",
        fields: [
          {
            name: "password",
            purpose: "password",
            ...(password ? { value: password } : {}),
          },
          ...(secretUrl || editingProfile?.fields.some((field) => field.purpose === "secret-url")
            ? [
                {
                  name:
                    editingProfile?.fields.find((field) => field.purpose === "secret-url")?.name ??
                    "deployment-bypass",
                  purpose: "secret-url" as const,
                  ...(secretUrl ? { value: secretUrl } : {}),
                },
              ]
            : []),
        ],
      });
      setDialogOpen(false);
      resetSecretForm();
      await loadProfiles();
    } catch {
      setStatus(
        "The profile could not be saved. Check the URL and that the operating-system vault is unlocked.",
      );
    } finally {
      setSaving(false);
    }
  };

  const beginEdit = (profile: BrowserCredentialProfileMetadata) => {
    setEditingProfile(profile);
    setLabel(profile.label);
    setLoginUrl(profile.loginUrl);
    setUsername(profile.username ?? "");
    setPassword("");
    setSecretUrl("");
    setAllowedOrigins(profile.allowedOrigins.join("\n"));
    setEnvironment(profile.environment);
    setStatus(null);
    setDialogOpen(true);
  };

  const remove = async (profile: BrowserCredentialProfileMetadata) => {
    if (!window.desktopBridge?.browserCredentials) return;
    const confirmed = await ensureLocalApi().dialogs.confirm(
      `Delete the browser credential profile “${profile.label}” from this device?`,
      { variant: "destructive" },
    );
    if (!confirmed) return;
    setStatus(null);
    try {
      await window.desktopBridge.browserCredentials.remove({
        environmentId: profile.environmentId,
        projectId: profile.projectId,
        profileId: profile.id,
      });
      await loadProfiles();
    } catch {
      setStatus("The profile could not be deleted.");
    }
  };

  return (
    <div className="border-t border-border/60 px-3 py-4 sm:px-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="max-w-2xl space-y-1">
          <div className="flex items-center gap-2 text-sm font-medium">
            <ShieldCheckIcon className="size-4 text-success" aria-hidden />
            Browser credential profiles
            <Badge variant="outline">Experimental</Badge>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Save development and staging logins in this device&apos;s secure vault. Agents receive
            only profile names and can use a value only for its approved project and exact origins.
          </p>
        </div>
        <Dialog
          open={dialogOpen}
          onOpenChange={(open) => {
            setDialogOpen(open);
            if (!open) resetSecretForm();
          }}
        >
          <DialogTrigger
            render={<Button size="sm" variant="outline" disabled={!selectedProject} />}
          >
            <PlusIcon className="size-3.5" aria-hidden />
            Add profile
          </DialogTrigger>
          <DialogPopup className="max-w-lg">
            <form onSubmit={submit}>
              <DialogHeader>
                <DialogTitle>
                  {editingProfile ? "Update test login" : "Set up a test login"}
                </DialogTitle>
                <DialogDescription>
                  Secret values go directly to the desktop vault and are never sent to the T3 server
                  or agent.
                </DialogDescription>
              </DialogHeader>
              <DialogPanel className="space-y-4">
                <div className="grid gap-1.5">
                  <Label htmlFor="credential-project">Project</Label>
                  <Input id="credential-project" value={selectedProject?.title ?? ""} readOnly />
                </div>
                <div className="grid gap-1.5 sm:grid-cols-2 sm:gap-3">
                  <div className="grid gap-1.5">
                    <Label htmlFor="credential-label">Profile name</Label>
                    <Input
                      id="credential-label"
                      value={label}
                      onChange={(event) => setLabel(event.target.value)}
                      required
                      autoComplete="off"
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="credential-environment">Environment</Label>
                    <Select
                      value={environment}
                      onValueChange={(value) =>
                        value && setEnvironment(value as BrowserCredentialEnvironment)
                      }
                    >
                      <SelectTrigger id="credential-environment">
                        <SelectValue>{environmentLabel(environment)}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        <SelectItem value="development">Development</SelectItem>
                        <SelectItem value="staging">Staging</SelectItem>
                      </SelectPopup>
                    </Select>
                  </div>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="credential-login-url">Sign-in URL</Label>
                  <Input
                    id="credential-login-url"
                    type="url"
                    value={loginUrl}
                    onChange={(event) => setLoginUrl(event.target.value)}
                    onBlur={() => {
                      const origin = exactOrigin(loginUrl);
                      if (origin && !allowedOrigins.trim()) setAllowedOrigins(origin);
                    }}
                    placeholder="https://dev.example.com/login"
                    required
                    autoComplete="off"
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="credential-username">Username or email</Label>
                  <Input
                    id="credential-username"
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                    autoComplete="off"
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="credential-password">Password</Label>
                  <Input
                    id="credential-password"
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    required={!editingProfile}
                    autoComplete="new-password"
                    placeholder={editingProfile ? "Leave blank to keep saved password" : undefined}
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="credential-origins">Exact allowed origins</Label>
                  <Textarea
                    id="credential-origins"
                    value={allowedOrigins}
                    onChange={(event) => setAllowedOrigins(event.target.value)}
                    rows={3}
                    placeholder={"https://dev.example.com\nhttps://identity.example.com"}
                    required
                  />
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    One per line. Add identity-provider origins explicitly; wildcards are rejected.
                  </p>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="credential-secret-url">Protected deployment URL (optional)</Label>
                  <Input
                    id="credential-secret-url"
                    type="password"
                    value={secretUrl}
                    onChange={(event) => setSecretUrl(event.target.value)}
                    autoComplete="new-password"
                  />
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    Consumed by the desktop session without entering browser history.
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
                  {saving ? "Saving…" : editingProfile ? "Save changes" : "Save and continue"}
                </Button>
              </DialogFooter>
            </form>
          </DialogPopup>
        </Dialog>
      </div>

      <div className="mt-4 grid gap-2 sm:grid-cols-[minmax(0,16rem)_1fr]">
        <Select
          value={selectedProjectKey || null}
          onValueChange={(value) => value && setSelectedProjectKey(value)}
        >
          <SelectTrigger aria-label="Credential profile project">
            <SelectValue>{selectedProject?.title ?? "Select a project"}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {projectOptions.map((project) => (
              <SelectItem
                key={projectKey(project.environmentId, project.id)}
                value={projectKey(project.environmentId, project.id)}
              >
                {project.title}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        <p className="self-center text-[11px] text-muted-foreground">
          Profiles follow this project across its threads and worktrees on this device.
        </p>
      </div>

      <div className="mt-3 space-y-2">
        {loading ? <p className="text-xs text-muted-foreground">Reading secure profiles…</p> : null}
        {!loading && profiles.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-center">
            <KeyRoundIcon className="mx-auto mb-2 size-4 text-muted-foreground" aria-hidden />
            <p className="text-xs font-medium">No profiles for this project</p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              Add one once, then fresh agent threads can recover expired test sessions.
            </p>
          </div>
        ) : null}
        {profiles.map((profile) => (
          <div
            key={profile.id}
            className="flex items-start justify-between gap-3 rounded-lg border border-border/60 bg-muted/15 px-3 py-2.5"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate text-xs font-medium">{profile.label}</span>
                <Badge variant="outline">{environmentLabel(profile.environment)}</Badge>
              </div>
              <p className="mt-1 truncate text-[11px] text-muted-foreground">{profile.loginUrl}</p>
              <p className="mt-1 text-[11px] text-muted-foreground">
                {profile.fields.map((field) => field.purpose).join(" · ")} ·{" "}
                {profile.allowedOrigins.length} approved{" "}
                {profile.allowedOrigins.length === 1 ? "origin" : "origins"}
              </p>
            </div>
            <div className="flex shrink-0 items-center">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Edit ${profile.label}`}
                onClick={() => beginEdit(profile)}
              >
                <PencilIcon className="size-3.5 text-muted-foreground" aria-hidden />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={`Delete ${profile.label}`}
                onClick={() => void remove(profile)}
              >
                <Trash2Icon className="size-3.5 text-muted-foreground" aria-hidden />
              </Button>
            </div>
          </div>
        ))}
        {status && !dialogOpen ? (
          <p className="text-xs text-destructive" role="alert">
            {status}
          </p>
        ) : null}
      </div>
    </div>
  );
}

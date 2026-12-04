'use client';

import { pluginLabel, track } from '@/lib/track';
import { useEffect, useRef, useState } from 'react';
import { type Connection, connect, HostError, type HostServices } from '@/lib/plugins/host';
import { type InstalledPlugin, runningPermissions } from '@/lib/plugins/installed';
import { API_VERSION, placeOfSlot } from '@/lib/plugins/manifest';
import {
  BOOT_MESSAGE,
  type FrameContext,
  type FrameSize,
  HELLO_MESSAGE,
  HOST_METHODS,
  type IdentityToken,
  MAX_STORAGE_BYTES,
  PROTOCOL_VERSION,
  type RowList,
  type RowNote,
  type Theme,
  THEME_TOKENS,
} from '@/lib/plugins/protocol';
import { parseSettings, resolveSettings } from '@/lib/settings/document';
import { settingsSnapshot, setSetting, subscribeSettings } from '@/lib/settings/client';
import { qualify } from '@/lib/settings/spec';
import type { PluginPageData } from './PluginPage';

/**
 * One frame of a plugin (DESIGN.md §10): its `main` HTML from its own origin, in a sandbox that lets it run scripts
 * and keep its own origin's storage and nothing else. It starts when it comes near the screen, so a page of plugins
 * costs nothing until scrolled to. Its only way to the page is the RPC (`lib/plugins/host.ts`): the frame says hello,
 * the page answers with a port and the context, and from then on the page answers its calls, checked against the
 * permissions the reader granted, and tells it when the theme or its settings change. It takes the height it asks
 * for (`ui.setHeight`, which the SDK sends as its body grows), and is told where it sits (`surface.place`) and how
 * big it is (`surface.size`, and `surface.resize` when that changes).
 */

export type ReadyPlugin = InstalledPlugin & { plugin: NonNullable<InstalledPlugin['plugin']> };

const SANDBOX = 'allow-scripts allow-same-origin';
const START_HEIGHT = 120;

/** The page's design tokens and whether it is light or dark, as plugins get them. */
export function readTheme(): Theme {
  const style = getComputedStyle(document.documentElement);
  const tokens: Record<string, string> = {};
  for (const name of THEME_TOKENS) {
    const value = style.getPropertyValue(name.startsWith('font-') ? `--${name}` : `--color-${name}`).trim();
    if (value) tokens[name] = value;
  }
  const scheme = style.colorScheme;
  const dark = scheme.includes('dark') && !scheme.includes('light');
  return { mode: dark || isDark(tokens.bg) ? 'dark' : 'light', tokens };
}

/** Whether a colour, as CSS gives it, is a dark one. */
function isDark(color: string | undefined): boolean {
  const hex = /^#([0-9a-f]{6})$/i.exec(color ?? '');
  if (!hex) return false;
  const n = parseInt(hex[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
}

/** The plugin's own settings, by name, as they resolve for the reader. */
function pluginSettings(plugin: ReadyPlugin): Record<string, unknown> {
  const s = settingsSnapshot();
  const specs = plugin.plugin.manifest.contributes.settings;
  const values = resolveSettings({ site: parseSettings(s.siteText), user: parseSettings(s.text) }, [
    { id: plugin.plugin.id, settings: specs },
  ]);
  return Object.fromEntries(Object.keys(specs).map((name) => [name, values[qualify(plugin.plugin.id, name)]]));
}

const localStorageKey = (pluginId: string) => `pp.plugin-storage.${pluginId}`;

function localStorageData(pluginId: string): Record<string, unknown> {
  try {
    const raw = JSON.parse(localStorage.getItem(localStorageKey(pluginId)) ?? '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

async function apiGet(path: string): Promise<unknown> {
  const res = await fetch(`/api/v1${path}`);
  const body = await res.json().catch(() => null);
  if (res.ok) return body;
  const message = body?.error?.message ?? `HTTP ${res.status}`;
  throw new HostError(res.status === 404 ? 'Unavailable' : res.status < 500 ? 'InvalidParams' : 'Internal', message);
}

/** An NDJSON route of the site's API: its rows, and the cursor of the chunk after. */
async function apiLines(path: string): Promise<{ rows: unknown[]; next: string | null }> {
  const res = await fetch(`/api/v1${path}`);
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const message = body?.error?.message ?? `HTTP ${res.status}`;
    throw new HostError(res.status === 404 ? 'Unavailable' : res.status < 500 ? 'InvalidParams' : 'Internal', message);
  }
  const text = await res.text();
  const rows = text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as unknown);
  return { rows, next: res.headers.get('x-next-cursor') };
}

/**
 * A token naming the reader to a plugin's backend (`server/plugins/identity.ts`). Kept per plugin while it has more
 * than a minute left, so a plugin that asks on every request costs one call to the site every few minutes.
 */
const identityTokens = new Map<string, IdentityToken>();

async function identityToken(plugin: ReadyPlugin): Promise<IdentityToken> {
  if (!settingsSnapshot().signedIn) {
    identityTokens.clear();
    throw new HostError('Unavailable', 'the reader is signed out');
  }
  const dev = plugin.from === 'dev';
  const key = `${dev ? 'dev:' : ''}${plugin.plugin.id}`;
  const kept = identityTokens.get(key);
  if (kept && Date.parse(kept.expiresAt) - Date.now() > 60_000) return kept;
  const res = await fetch('/api/v1/me/plugins/identity', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ plugin: plugin.plugin.id, ...(dev ? { dev: true } : {}) }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const message = body?.error?.message ?? `HTTP ${res.status}`;
    throw new HostError(
      res.status === 401 ? 'Unavailable' : res.status === 403 ? 'PermissionDenied' : 'Internal',
      message,
    );
  }
  identityTokens.set(key, body as IdentityToken);
  return body as IdentityToken;
}

interface Latest {
  plugin: ReadyPlugin;
  page: PluginPageData | null;
  viewer: { signedIn: boolean; isOwner: boolean };
  surface: PluginSurface;
}

function frameSize(frame: HTMLIFrameElement | null): FrameSize {
  const box = frame?.getBoundingClientRect();
  return { width: Math.round(box?.width ?? 0), height: Math.round(box?.height ?? 0) };
}

/** What a frame knows: `pp.context` at boot, and `context.get`. */
function frameContext({ plugin: p, page: pg, viewer: v, surface: s }: Latest, size: FrameSize): FrameContext {
  return {
    plugin: {
      id: p.plugin.id,
      name: p.plugin.manifest.name,
      version: p.plugin.manifest.version,
      sha: p.plugin.commit,
      dev: p.from === 'dev',
    },
    surface:
      s.type === 'panel'
        ? {
            type: 'panel',
            panel: s.id,
            slot: s.slot ?? '',
            place: placeOfSlot(s.slot ?? '') ?? '',
            size,
            ...(s.submission && { submission: s.submission }),
            ...(s.config && { config: s.config }),
          }
        : s.type === 'action'
          ? { type: 'action', action: s.id, size }
          : s.type === 'rows'
            ? { type: 'rows', list: s.list ?? 'home', papers: s.papers ?? [] }
            : s.type === 'popover'
              ? { type: 'popover', list: s.list ?? 'home', command: s.id, paper: s.paper ?? '', size }
              : { type: 'page', page: s.id, path: s.path ?? [], size },
    page: pg?.page ?? null,
    scopes: pg?.scopes ?? [],
    viewer: v,
    theme: readTheme(),
    settings: pluginSettings(p),
    site: window.location.origin,
    methods: Object.keys(HOST_METHODS),
  };
}

export interface PluginSurface {
  type: 'panel' | 'page' | 'action' | 'rows' | 'popover';
  /** The panel's, page's or action's id; a popover's command; `rows` for a list's frame. */
  id: string;
  /** A list's frames: which list, the papers it shows (`rows`), the row a popover is beside. */
  list?: RowList;
  papers?: string[];
  paper?: string;
  /** A panel's slot (`venue.main`); a page's path after its id. */
  slot?: string;
  path?: string[];
  /** A `paper.submission` panel's submission, by its venue. */
  submission?: { venue: { id: string; name: string } };
  /** A `paper.author` panel's settings, as the paper's authors set them. */
  config?: Record<string, unknown>;
}

export function PluginFrame({
  plugin,
  surface,
  page,
  viewer,
  title,
  onConnect,
  fill = false,
  hidden = false,
  onRowNotes,
  onClose,
}: {
  plugin: ReadyPlugin;
  surface: PluginSurface;
  page: PluginPageData | null;
  viewer: { signedIn: boolean; isOwner: boolean };
  title: string;
  onConnect?: (connection: Connection | null) => void;
  /** Fill the box it is in (a `"layout": "full"` page), whatever height the frame asks for. */
  fill?: boolean;
  /** A frame with nothing to draw (a list's rows frame): it starts at once and takes no room. */
  hidden?: boolean;
  /** On a list's frames: the notes it sets on rows (`rows.set`). */
  onRowNotes?: (notes: Record<string, RowNote | null>) => void;
  /** A popover's frame: it asks to be closed (`ui.close`). */
  onClose?: () => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [started, setStarted] = useState(hidden);
  const [height, setHeight] = useState(START_HEIGHT);
  // The latest of what the page knows, for services that outlive a render.
  const latest = useRef({ plugin, page, viewer, surface, onConnect, onRowNotes, onClose });
  const connectionRef = useRef<Connection | null>(null);
  useEffect(() => {
    latest.current = { plugin, page, viewer, surface, onConnect, onRowNotes, onClose };
  });

  const { origin } = plugin.plugin;
  const src = new URL(plugin.plugin.manifest.main, plugin.plugin.baseUrl).href;

  // Start once near the screen, and keep running from then on.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || started) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setStarted(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px 0px' },
    );
    observer.observe(frame);
    return () => observer.disconnect();
  }, [started]);

  useEffect(() => {
    if (!started) return;
    const frame = frameRef.current;
    if (!frame) return;
    let connection: Connection | null = null;

    const context = () => frameContext(latest.current, frameSize(frame));
    const services: HostServices = {
      context,
      // A dev plugin runs with what it asks for; a site default with what it asks for less what only the reader can
      // give and hasn't (`identity`); any other with what the reader granted, which the server checked covers it
      // before listing it as ready.
      get permissions() {
        return runningPermissions(latest.current.plugin);
      },
      get settingSpecs() {
        return latest.current.plugin.plugin.manifest.contributes.settings;
      },
      settings: () => pluginSettings(latest.current.plugin),
      setSetting: async (name, value) => {
        await setSetting(qualify(latest.current.plugin.plugin.id, name), value === null ? undefined : value);
      },
      storageGet: async () => {
        const id = latest.current.plugin.plugin.id;
        if (!settingsSnapshot().signedIn) return localStorageData(id);
        const body = (await apiGet(`/me/plugins/storage?plugin=${encodeURIComponent(id)}`)) as {
          data: Record<string, unknown>;
        };
        return body.data;
      },
      storageSet: async (key, value) => {
        const id = latest.current.plugin.plugin.id;
        if (!settingsSnapshot().signedIn) {
          const data = localStorageData(id);
          if (value === null) delete data[key];
          else data[key] = value;
          const text = JSON.stringify(data);
          if (text.length > MAX_STORAGE_BYTES) throw new HostError('InvalidParams', 'storage is full (64 KB)');
          try {
            localStorage.setItem(localStorageKey(id), text);
          } catch {
            throw new HostError('Unavailable', "this browser won't keep it");
          }
          return;
        }
        const res = await fetch('/api/v1/me/plugins/storage', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ plugin: id, key, value }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new HostError('InvalidParams', body?.error?.message ?? `HTTP ${res.status}`);
        }
      },
      api: apiGet,
      apiLines,
      identityToken: () => identityToken(latest.current.plugin),
      setHeight: (h) => setHeight(Math.max(0, h)),
      openUrl: (url) => {
        track('plugin_link_opened', { plugin: pluginLabel(latest.current.plugin) });
        // A page of this site opens in place, as its own links do, but only on a click or a key in the frame (which
        // activates this window too): a plugin can't move the reader off the page on its own.
        const own = new URL(url).origin === window.location.origin;
        if (own && navigator.userActivation?.isActive) window.location.assign(url);
        else window.open(url, '_blank', 'noopener,noreferrer');
      },
      setPath: (path) => {
        const { surface, plugin } = latest.current;
        if (surface.type !== 'page') throw new HostError('Unavailable', "ui.setPath is for a plugin's own page");
        const address = ['x', ...plugin.plugin.id.split('/'), surface.id, ...path].map(encodeURIComponent).join('/');
        window.history.replaceState(window.history.state, '', `/${address}`);
      },
      ...(latest.current.onRowNotes && {
        setRowNotes: (notes: Record<string, RowNote | null>) => latest.current.onRowNotes?.(notes),
      }),
      close: () => latest.current.onClose?.(),
    };

    function onMessage(event: MessageEvent) {
      if (!frame || event.source !== frame.contentWindow || event.origin !== origin) return;
      const data = event.data as { type?: unknown; protocol?: unknown } | null;
      if (data?.type !== HELLO_MESSAGE || data.protocol !== PROTOCOL_VERSION) return;
      // A hello after boot is the frame's page loading again: it gets a new port.
      if (!connection)
        track('plugin_started', { plugin: pluginLabel(latest.current.plugin), target: latest.current.surface.type });
      connection?.close();
      const channel = new MessageChannel();
      connection = connect(channel.port1, services);
      connectionRef.current = connection;
      frame.contentWindow!.postMessage(
        { type: BOOT_MESSAGE, protocol: PROTOCOL_VERSION, apiVersion: API_VERSION, context: context() },
        origin,
        [channel.port2],
      );
      latest.current.onConnect?.(connection);
    }
    window.addEventListener('message', onMessage);

    // Tell the frame when its settings or the theme change.
    let lastSettings = JSON.stringify(pluginSettings(latest.current.plugin));
    const stopSettings = subscribeSettings(() => {
      const next = pluginSettings(latest.current.plugin);
      const text = JSON.stringify(next);
      if (text === lastSettings) return;
      lastSettings = text;
      connection?.emit('settings.change', next);
    });
    let lastTheme = JSON.stringify(readTheme());
    const themeChanged = () => {
      const theme = readTheme();
      const text = JSON.stringify(theme);
      if (text === lastTheme) return;
      lastTheme = text;
      connection?.emit('theme.change', theme);
    };
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', themeChanged);
    const observer = new MutationObserver(themeChanged);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });

    // Tell the frame its new size when it changes: the window, the column, or its own height.
    let lastSize = JSON.stringify(frameSize(frame));
    const resized = new ResizeObserver(() => {
      const size = frameSize(frame);
      const text = JSON.stringify(size);
      if (text === lastSize) return;
      lastSize = text;
      connection?.emit('surface.resize', size);
    });
    resized.observe(frame);

    frame.src = src;
    return () => {
      window.removeEventListener('message', onMessage);
      resized.disconnect();
      stopSettings();
      media.removeEventListener('change', themeChanged);
      observer.disconnect();
      connection?.close();
      connectionRef.current = null;
      latest.current.onConnect?.(null);
    };
  }, [started, src, origin]);

  // The reader signing in or out, or becoming the page's owner: the frame's context changes.
  const viewerKey = `${viewer.signedIn}/${viewer.isOwner}`;
  const lastViewer = useRef(viewerKey);
  useEffect(() => {
    if (lastViewer.current === viewerKey) return;
    lastViewer.current = viewerKey;
    connectionRef.current?.emit('context.change', frameContext(latest.current, frameSize(frameRef.current)));
  }, [viewerKey]);

  // A list's frame is told when the papers listed change (the reader moved to another page of the list, say).
  const papersKey = surface.type === 'rows' ? JSON.stringify(surface.papers ?? []) : '';
  const lastPapers = useRef(papersKey);
  useEffect(() => {
    if (lastPapers.current === papersKey) return;
    lastPapers.current = papersKey;
    connectionRef.current?.emit('rows.change', { papers: latest.current.surface.papers ?? [] });
  }, [papersKey]);

  return (
    <iframe
      ref={frameRef}
      title={title}
      sandbox={SANDBOX}
      referrerPolicy="no-referrer"
      className={hidden ? 'hidden' : 'block w-full border-0 bg-transparent'}
      style={hidden ? undefined : { height: fill ? '100%' : height }}
      aria-hidden={hidden || undefined}
      tabIndex={hidden ? -1 : undefined}
    />
  );
}

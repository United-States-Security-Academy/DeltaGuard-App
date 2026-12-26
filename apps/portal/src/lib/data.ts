import 'server-only';

import { firstParam } from '@deltaguard/shared';
import { cache } from 'react';
import { z } from 'zod';

import { requireClient } from './auth';
import { loadError } from './server-errors';
import { createClient } from './supabase/server';

// Everything goes through the portal_* database functions, which only ever
// return the signed-in client's own sites (and refuse anyone else).

export type PortalSite = {
  id: string;
  name: string;
  address: string | null;
  time_zone: string;
  active: boolean;
};

/** The client's active sites, once per request. */
export const activeSites = cache(async (): Promise<PortalSite[]> => {
  await requireClient();
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('portal_sites');
  if (error) throw loadError('your sites', error);
  return data.filter((s) => s.active);
});

/** `?site=` when it is one of the client's sites, else the first site (or null: none). */
export function pickSite(param: unknown, sites: PortalSite[]): PortalSite | null {
  const id = z.uuid().safeParse(firstParam(param));
  return (id.success && sites.find((s) => s.id === id.data)) || sites[0] || null;
}

/** The home page for a site ("/" alone when the client has one site). */
export function siteHref(siteId: string | null | undefined, sites: { id: string }[]): string {
  return siteId && sites.length > 1 ? `/?site=${siteId}` : '/';
}

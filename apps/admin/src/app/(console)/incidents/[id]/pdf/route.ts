import { INCIDENT_PHOTOS_BUCKET, recordIdSchema, toZoned } from '@deltaguard/shared';
import { NextResponse } from 'next/server';

import { getStaffSession } from '@/lib/auth';
import { type IncidentPdfInput, renderIncidentPdf } from '@/lib/incident-pdf';
import { createClient } from '@/lib/supabase/server';

import { getTimeZone, siteZoneOr } from '../../../schedule/data';
import { type LoadedIncident, loadIncident } from '../../data';

/**
 * GET /incidents/<id>/pdf: one incident report as a PDF (details, history,
 * photos). Loaded as the signed-in staff member, so RLS decides access.
 */
export async function GET(_request: Request, { params }: RouteContext<'/incidents/[id]/pdf'>) {
  const staff = await getStaffSession();
  if (!staff) return new NextResponse('Not allowed', { status: 403 });

  const id = recordIdSchema.safeParse(await params);
  if (!id.success) return new NextResponse('Not found', { status: 404 });

  const supabase = await createClient();
  const incident = await loadIncident(supabase, id.data.id).catch(() => null);
  if (!incident) return new NextResponse('Not found', { status: 404 });
  // In the site's local time (phase 23a), else the company's.
  const timeZone = siteZoneOr(incident.sites?.time_zone, await getTimeZone(supabase));

  // Photos straight from the private bucket (never through a public link).
  const photos: Uint8Array[] = [];
  for (const p of incident.incident_photos) {
    const { data } = await supabase.storage.from(INCIDENT_PHOTOS_BUCKET).download(p.storage_path);
    if (data) photos.push(new Uint8Array(await data.arrayBuffer()));
  }

  const bytes = await renderIncidentPdf(
    staffPdfInput(incident),
    photos,
    timeZone,
    staff.email ?? staff.role,
  );
  const day = toZoned(incident.occurred_at, timeZone).date;
  return new NextResponse(Buffer.from(bytes), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="incident-${day}-${incident.id.slice(0, 8)}.pdf"`,
      'Cache-Control': 'no-store',
    },
  });
}

/** Everything staff see, including reviewer notes, history and the officer's phone. */
function staffPdfInput(incident: LoadedIncident): IncidentPdfInput {
  return {
    id: incident.id,
    category: incident.category,
    severity: incident.severity,
    status: incident.status,
    occurredAt: incident.occurred_at,
    submittedAt: incident.submitted_at,
    site: {
      name: incident.sites?.name ?? null,
      clientName: incident.sites?.clients?.name ?? null,
      address: incident.sites?.address ?? null,
    },
    reportedBy: `${incident.officer?.full_name ?? 'Unknown'}${incident.officer?.phone ? ` (${incident.officer.phone})` : ''}`,
    shift: incident.shifts
      ? { startsAt: incident.shifts.starts_at, endsAt: incident.shifts.ends_at }
      : null,
    policeCalled: incident.police_called,
    reviewed: incident.reviewed_at
      ? { at: incident.reviewed_at, by: incident.reviewer?.full_name ?? null }
      : null,
    description: incident.description,
    peopleInvolved: incident.people_involved,
    reviewNotes: incident.review_notes,
    history: incident.history.map((h) => ({
      at: h.changed_at,
      from: h.from_status,
      to: h.to_status,
      by: h.profiles?.full_name ?? null,
      notes: h.notes,
    })),
  };
}

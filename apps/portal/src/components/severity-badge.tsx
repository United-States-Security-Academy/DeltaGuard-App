import { INCIDENT_SEVERITY_LABELS, type IncidentSeverity } from '@deltaguard/shared';

import { Badge, type BadgeTone } from './ui';

const SEVERITY_TONE: Record<IncidentSeverity, BadgeTone> = {
  low: 'neutral',
  medium: 'warn',
  high: 'bad',
  critical: 'bad',
};

export function SeverityBadge({ severity }: { severity: IncidentSeverity }) {
  return (
    <Badge tone={SEVERITY_TONE[severity] ?? 'neutral'}>
      {severity === 'critical' ? '⚠ ' : ''}
      {INCIDENT_SEVERITY_LABELS[severity] ?? severity}
    </Badge>
  );
}

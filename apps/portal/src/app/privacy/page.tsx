import type { Metadata } from 'next';

import { LegalPage } from '@/components/legal';

export const metadata: Metadata = { title: 'DeltaGuard Privacy Policy' };

export default function Page() {
  return <LegalPage document="privacy" />;
}

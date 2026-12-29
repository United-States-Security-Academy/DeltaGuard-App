import type { Metadata } from 'next';

import { LegalPage } from '@/components/legal';

export const metadata: Metadata = { title: 'DeltaGuard Terms of Use' };

export default function Page() {
  return <LegalPage document="terms" />;
}

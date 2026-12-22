import React from 'react';
import type { Metadata } from 'next';
import AboutContent from './AboutContent';
import { createPageMetadata, SITE_NAME } from '@/lib/seo';

export const metadata: Metadata = createPageMetadata({
  title: `About Us | B2B IT Sales Consulting | ${SITE_NAME}`,
  description: `Learn about ${SITE_NAME}. We help B2B IT service providers and technical founders build predictable sales engines and enter global markets.`,
  path: "/about",
});

export default function AboutPage() {
  return <AboutContent />;
}

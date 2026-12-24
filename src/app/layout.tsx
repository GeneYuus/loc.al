import type { Metadata } from "next";
import localFont from "next/font/local";
import { AppChrome } from "@/components/AppChrome";
import { AuthProvider } from "@/components/AuthProvider";
import { LightboxNavProvider } from "@/components/LightboxNavProvider";
import { MotionShell } from "@/components/MotionShell";
import { VaultOverlayProvider } from "@/components/VaultOverlayProvider";
import { getBuildRevision } from "@/lib/build-revision";
import "./globals.css";

const areal = localFont({
  src: "../../node_modules/@aredotna/tokens/fonts/areal.woff2",
  variable: "--font-areal",
  weight: "100 900",
  style: "normal",
  display: "swap",
  fallback: ["Arial", "Helvetica", "sans-serif"],
});

const THEME_INIT_SCRIPT = `(function(){try{var p=localStorage.getItem('loc-al-theme')||localStorage.getItem('localna-theme')||'system';var m=p;if(p==='twilight'){var h=new Date().getHours();m=h>=5&&h<9?'dawn':h>=9&&h<17?'light':h>=17&&h<21?'dusk':'dark';}else if(p==='system'||(p!=='light'&&p!=='dark'&&p!=='dawn'&&p!=='dusk')){m=window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';}var r=document.documentElement;r.dataset.theme=m;r.classList.toggle('dark',m==='dark'||m==='dusk');var d=localStorage.getItem('loc-al-density');r.dataset.density=(d==='compact'||d==='comfortable'||d==='spacious')?d:'comfortable';}catch(e){}})();`;

export const metadata: Metadata = {
  title: "loc.al — Self-Hosted Visual Research Archive",
  description:
    "Self-hosted Are.na alternative on Next.js, PostgreSQL 17, and content-addressed local media storage.",
  openGraph: {
    title: "loc.al — Self-Hosted Visual Research Archive",
    description:
      "Self-hosted Are.na alternative on Next.js, PostgreSQL 17, and content-addressed local media storage.",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "loc.al — Self-Hosted Visual Research Archive",
    description:
      "Self-hosted Are.na alternative on Next.js, PostgreSQL 17, and content-addressed local media storage.",
  },
};

export default function RootLayout({
  children,
  modal,
}: {
  children: React.ReactNode;
  modal: React.ReactNode;
}) {
  const buildRevision = getBuildRevision();
  return (
    <html lang="en" className={areal.variable} suppressHydrationWarning>
      <head>
        <meta name="loc-al-build" content={buildRevision} />
        <link
          rel="preconnect"
          href="https://d2w9rnfcy7mm78.cloudfront.net"
          crossOrigin=""
        />
        <link
          rel="dns-prefetch"
          href="https://d2w9rnfcy7mm78.cloudfront.net"
        />
        <link
          rel="preconnect"
          href="https://images.are.na"
          crossOrigin=""
        />
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body
        className="bg-arena-bg text-arena-fg antialiased"
        suppressHydrationWarning
      >
        <MotionShell>
          <AuthProvider>
            <VaultOverlayProvider>
              <LightboxNavProvider>
                <AppChrome>
                  {children}
                  {modal}
                </AppChrome>
              </LightboxNavProvider>
            </VaultOverlayProvider>
          </AuthProvider>
        </MotionShell>
      </body>
    </html>
  );
}

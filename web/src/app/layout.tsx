import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Script from "next/script";
import { AppProviders } from "@/components/providers/AppProviders";
import { DashboardShell } from "@/components/layout/DashboardShell";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: {
    default: "JRemote · Escritorio remoto",
    template: "%s · JRemote",
  },
  description: "Accede y administra tus dispositivos remotos con JRemote.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="es"
      suppressHydrationWarning
      data-theme="system"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <head>
        <Script id="theme-bootstrap" strategy="beforeInteractive">
          {`try { const theme = localStorage.getItem('jremote-theme'); if (theme === 'light' || theme === 'dark' || theme === 'system') document.documentElement.dataset.theme = theme; } catch { document.documentElement.dataset.theme = 'system'; }`}
        </Script>
      </head>
      <body className="min-h-full flex flex-col">
        <AppProviders>
          <DashboardShell>{children}</DashboardShell>
        </AppProviders>
      </body>
    </html>
  );
}

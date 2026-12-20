import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Product Database (IT)",
  description: "Load Digitech repair, sales, and replacement workbooks.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}

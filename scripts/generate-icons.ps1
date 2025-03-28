Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System;
using System.IO;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;

public static class IconBuilder {
    public static Bitmap RenderLogo(int size) {
        Bitmap bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
        using (Graphics g = Graphics.FromImage(bmp)) {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.Clear(Color.Transparent);

            float s = size / 20.0f;
            float radius = 4.5f * s;
            float diameter = radius * 2.0f;

            using (GraphicsPath path = new GraphicsPath()) {
                RectangleF rect = new RectangleF(0, 0, size, size);
                path.AddArc(rect.X, rect.Y, diameter, diameter, 180, 90);
                path.AddArc(rect.Right - diameter, rect.Y, diameter, diameter, 270, 90);
                path.AddArc(rect.Right - diameter, rect.Bottom - diameter, diameter, diameter, 0, 90);
                path.AddArc(rect.X, rect.Bottom - diameter, diameter, diameter, 90, 90);
                path.CloseFigure();

                g.SetClip(path);

                // Base background #18191D
                using (SolidBrush bg = new SolidBrush(Color.FromArgb(255, 24, 25, 29))) {
                    g.FillRectangle(bg, 0, 0, size, size);
                }

                // Facet 1: #087CFA polygon (11,0)-(20,0)-(20,9)
                PointF[] f1 = new PointF[] {
                    new PointF(11.0f * s, 0),
                    new PointF(20.0f * s, 0),
                    new PointF(20.0f * s, 9.0f * s)
                };
                using (SolidBrush b1 = new SolidBrush(Color.FromArgb(255, 8, 124, 250))) {
                    g.FillPolygon(b1, f1);
                }

                // Facet 2: #38EF7D opacity 0.85 polygon (15,0)-(20,0)-(20,5)
                PointF[] f2 = new PointF[] {
                    new PointF(15.0f * s, 0),
                    new PointF(20.0f * s, 0),
                    new PointF(20.0f * s, 5.0f * s)
                };
                using (SolidBrush b2 = new SolidBrush(Color.FromArgb(216, 56, 239, 125))) {
                    g.FillPolygon(b2, f2);
                }

                // Facet 3: #FE2857 opacity 0.95 polygon (0,9)-(12,20)-(0,20)
                PointF[] f3 = new PointF[] {
                    new PointF(0, 9.0f * s),
                    new PointF(12.0f * s, 20.0f * s),
                    new PointF(0, 20.0f * s)
                };
                using (SolidBrush b3 = new SolidBrush(Color.FromArgb(242, 254, 40, 87))) {
                    g.FillPolygon(b3, f3);
                }

                // Facet 4: #FC801D polygon (0,13)-(8,20)-(0,20)
                PointF[] f4 = new PointF[] {
                    new PointF(0, 13.0f * s),
                    new PointF(8.0f * s, 20.0f * s),
                    new PointF(0, 20.0f * s)
                };
                using (SolidBrush b4 = new SolidBrush(Color.FromArgb(255, 252, 128, 29))) {
                    g.FillPolygon(b4, f4);
                }

                // Dark overlay #141518 opacity 0.45
                using (SolidBrush bOverlay = new SolidBrush(Color.FromArgb(115, 20, 21, 24))) {
                    g.FillRectangle(bOverlay, 0, 0, size, size);
                }

                g.ResetClip();

                // Border #2F3339 stroke 1.0
                using (Pen borderPen = new Pen(Color.FromArgb(255, 47, 51, 57), Math.Max(1.0f, 1.0f * s))) {
                    g.DrawPath(borderPen, path);
                }
            }

            // Geometric J: M7 5.2 H11 V11.8 C11 13.5 9.7 14.8 7.8 14.8 C6.4 14.8 5.4 14.1 4.9 13.1
            using (GraphicsPath jPath = new GraphicsPath()) {
                jPath.AddLine(7.0f * s, 5.2f * s, 11.0f * s, 5.2f * s);
                jPath.AddLine(11.0f * s, 5.2f * s, 11.0f * s, 11.8f * s);
                jPath.AddBezier(
                    11.0f * s, 11.8f * s,
                    11.0f * s, 13.5f * s,
                    9.7f * s, 14.8f * s,
                    7.8f * s, 14.8f * s
                );
                jPath.AddBezier(
                    7.8f * s, 14.8f * s,
                    6.4f * s, 14.8f * s,
                    5.4f * s, 14.1f * s,
                    4.9f * s, 13.1f * s
                );
                using (Pen jPen = new Pen(Color.White, 2.2f * s)) {
                    jPen.StartCap = LineCap.Round;
                    jPen.EndCap = LineCap.Round;
                    jPen.LineJoin = LineJoin.Round;
                    g.DrawPath(jPen, jPath);
                }
            }

            // Terminal caret: #3574F0 rect at (12.2, 13.2) size (4.2, 1.8) rx 0.5
            float cRadius = 0.5f * s;
            float cDiam = cRadius * 2.0f;
            RectangleF cRect = new RectangleF(12.2f * s, 13.2f * s, 4.2f * s, 1.8f * s);
            using (GraphicsPath cPath = new GraphicsPath()) {
                cPath.AddArc(cRect.X, cRect.Y, cDiam, cDiam, 180, 90);
                cPath.AddArc(cRect.Right - cDiam, cRect.Y, cDiam, cDiam, 270, 90);
                cPath.AddArc(cRect.Right - cDiam, cRect.Bottom - cDiam, cDiam, cDiam, 0, 90);
                cPath.AddArc(cRect.X, cRect.Bottom - cDiam, cDiam, cDiam, 90, 90);
                cPath.CloseFigure();
                using (SolidBrush caretBrush = new SolidBrush(Color.FromArgb(255, 53, 116, 240))) {
                    g.FillPath(caretBrush, cPath);
                }
            }
        }
        return bmp;
    }

    public static void BuildAll(string rootDir) {
        string buildDir = Path.Combine(rootDir, "build");
        string publicDir = Path.Combine(rootDir, "public");
        Directory.CreateDirectory(buildDir);
        Directory.CreateDirectory(publicDir);

        using (Bitmap b512 = RenderLogo(512)) {
            b512.Save(Path.Combine(buildDir, "icon.png"), ImageFormat.Png);
        }
        using (Bitmap b256 = RenderLogo(256)) {
            b256.Save(Path.Combine(publicDir, "icon.png"), ImageFormat.Png);
        }

        int[] sizes = new int[] { 256, 128, 64, 48, 32, 16 };
        byte[][] pngs = new byte[sizes.Length][];
        for (int i = 0; i < sizes.Length; i++) {
            using (Bitmap b = RenderLogo(sizes[i])) {
                using (MemoryStream ms = new MemoryStream()) {
                    b.Save(ms, ImageFormat.Png);
                    pngs[i] = ms.ToArray();
                }
            }
        }

        string icoPath = Path.Combine(buildDir, "icon.ico");
        using (FileStream fs = File.Create(icoPath))
        using (BinaryWriter bw = new BinaryWriter(fs)) {
            bw.Write((ushort)0); // reserved
            bw.Write((ushort)1); // type (1 = icon)
            bw.Write((ushort)sizes.Length);

            int offset = 6 + (sizes.Length * 16);
            for (int i = 0; i < sizes.Length; i++) {
                int sz = sizes[i];
                bw.Write((byte)(sz >= 256 ? 0 : sz));
                bw.Write((byte)(sz >= 256 ? 0 : sz));
                bw.Write((byte)0);
                bw.Write((byte)0);
                bw.Write((ushort)1);
                bw.Write((ushort)32);
                bw.Write((uint)pngs[i].Length);
                bw.Write((uint)offset);
                offset += pngs[i].Length;
            }

            for (int i = 0; i < sizes.Length; i++) {
                bw.Write(pngs[i]);
            }
        }
        Console.WriteLine("Built build/icon.ico, build/icon.png, and public/icon.png successfully!");
    }
}
"@

[IconBuilder]::BuildAll("c:\Users\Takis\Desktop\JetIDE")

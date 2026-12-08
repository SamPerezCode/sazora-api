import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import PDFDocument from "pdfkit";
import sharp from "sharp";

const profile = {
  id: "DIG_E200I_WINDOWS_72_EXPERIMENTAL_V1",
  physicalPaperWidthMm: 80,
  pdfPageWidthMm: 72,
  pdfPageHeightMm: 297,
  innerMarginMm: 2,
} as const;

const mm = (value: number): number => (value * 72) / 25.4;

const buildCompatibilitySample = async (): Promise<Buffer> => {
  // Logo geométrico ficticio. No consulta la marca del negocio.
  const logo = await sharp(
    Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="80">' +
        '<rect width="300" height="80" fill="white"/>' +
        '<circle cx="40" cy="40" r="28" fill="none" stroke="black" stroke-width="5"/>' +
        '<rect x="90" y="17" width="190" height="12" fill="black"/>' +
        '<rect x="90" y="43" width="140" height="12" fill="black"/>' +
        "</svg>",
    ),
  )
    .png()
    .toBuffer();

  return new Promise<Buffer>((resolvePdf, reject) => {
    const width = mm(profile.pdfPageWidthMm);
    const height = mm(profile.pdfPageHeightMm);
    const margin = mm(profile.innerMarginMm);
    const contentWidth = width - margin * 2;

    const document = new PDFDocument({
      autoFirstPage: false,
      bufferPages: true,
      info: {
        Title: "DIG-E200I - muestra experimental de 72 mm",
        Author: "Sazora - piloto local",
      },
    });

    const chunks: Buffer[] = [];

    document.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });

    document.on("error", reject);

    document.on("end", () => {
      resolvePdf(Buffer.concat(chunks));
    });

    try {
      document.addPage({
        size: [width, height],
        margins: {
          top: margin,
          bottom: margin,
          left: margin,
          right: margin,
        },
      });

      // Marco para comprobar recortes y márgenes.
      document
        .lineWidth(0.5)
        .rect(margin, margin, contentWidth, height - margin * 2)
        .stroke();

      // fit conserva la proporción del logo.
      document.image(logo, (width - mm(30)) / 2, mm(6), {
        fit: [mm(30), mm(12)],
        align: "center",
        valign: "center",
      });

      let y = mm(22);

      const text = (value: string, bold = false, centered = false): void => {
        document.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9);

        const textHeight = document.heightOfString(value, {
          width: contentWidth,
        });

        document.text(value, margin, y, {
          width: contentWidth,
          align: centered ? "center" : "left",
        });

        y += textHeight + 4;
      };

      const row = (left: string, right: string): void => {
        document.font("Helvetica").fontSize(9);

        const rightWidth = mm(22);
        const leftWidth = contentWidth - rightWidth - mm(2);

        const rowHeight = Math.max(
          document.heightOfString(left, {
            width: leftWidth,
          }),
          document.heightOfString(right, {
            width: rightWidth,
          }),
        );

        document.text(left, margin, y, {
          width: leftWidth,
        });

        document.text(right, width - margin - rightWidth, y, {
          width: rightWidth,
          align: "right",
        });

        y += rowHeight + 4;
      };

      text("MUESTRA FICTICIA - NO COMERCIAL", true, true);
      text("Perfil experimental de compatibilidad", false, true);
      text(profile.id, false, true);

      text("Papel fisico: 80 mm. Pagina PDF: 72 x 297 mm.");
      text("Margen interior: 2 mm. Contenido: 68 mm.");
      text("Sin compensacion de escala horizontal ni vertical.");
      text("Prueba de caracteres: café, sándwich, piña, ñ.");

      text("--------------------------------");

      // Todos los valores son literales ficticios.
      // No se consultan ni recalculan datos comerciales.
      text("Pan de prueba con nombre largo para revisar ajuste", true);
      row("2 x $3.240,00", "$6.480,00");

      text("Agua de prueba", true);
      row("1 x $2.160,00", "$2.160,00");

      text("--------------------------------");

      row("Base antes de impuestos", "$8.000,00");
      row("Impuestos", "$640,00");
      row("TOTAL FICTICIO", "$8.640,00");

      text("Valores fijos de demostracion. No acredita un pago.");

      if (y > mm(140)) {
        throw new Error("La muestra invade el espacio de calibracion");
      }

      document.font("Helvetica-Bold").fontSize(9);

      document.text("MEDIR ENTRE LAS MARCAS EXTREMAS", margin, mm(145), {
        width: contentWidth,
        align: "center",
      });

      // Regla horizontal: exactamente 50 mm.
      document.lineWidth(0.7);

      document.moveTo(mm(11), mm(158)).lineTo(mm(61), mm(158)).stroke();

      document.moveTo(mm(11), mm(156)).lineTo(mm(11), mm(160)).stroke();

      document.moveTo(mm(61), mm(156)).lineTo(mm(61), mm(160)).stroke();

      document.font("Helvetica").fontSize(9);

      document.text("Horizontal: 50 mm", margin, mm(162), {
        width: contentWidth,
        align: "center",
      });

      // Regla vertical: exactamente 100 mm.
      document.moveTo(mm(8), mm(175)).lineTo(mm(8), mm(275)).stroke();

      for (let distance = 0; distance <= 100; distance += 10) {
        const tickY = mm(175 + distance);

        document.moveTo(mm(6), tickY).lineTo(mm(10), tickY).stroke();

        document.text(String(distance), mm(12), tickY - 4, {
          width: mm(10),
        });
      }

      document.text("Vertical: 100 mm", mm(27), mm(210), {
        width: mm(38),
      });

      // Cuadrado para detectar deformación entre ejes.
      document.rect(mm(48), mm(180), mm(10), mm(10)).stroke();

      document.fontSize(8);

      document.text("10 x 10 mm", mm(43), mm(193), {
        width: mm(24),
      });

      document.text(
        "Medir en papel. No medir la captura de pantalla.",
        margin,
        mm(282),
        {
          width: contentWidth,
          align: "center",
        },
      );

      if (document.bufferedPageRange().count !== 1) {
        throw new Error("La muestra debe contener exactamente una pagina");
      }

      document.end();
    } catch (error) {
      document.destroy();

      reject(
        error instanceof Error
          ? error
          : new Error("No fue posible generar la muestra"),
      );
    }
  });
};

const main = async (): Promise<void> => {
  const pdf = await buildCompatibilitySample();

  const output = resolve(
    tmpdir(),
    "sazora-print-pilot",
    "dig-e200i-72mm-experimental-v1.pdf",
  );

  await mkdir(dirname(output), {
    recursive: true,
  });

  // Evita sobrescribir incluso una muestra anterior.
  await writeFile(output, pdf, {
    flag: "wx",
  });

  console.log("PDF experimental generado:", output);
  console.log("Papel fisico: 80 mm; pagina PDF: 72 x 297 mm.");
  console.log("Margen interior: 2 mm; contenido: 68 mm.");
  console.log("SHA-256:", createHash("sha256").update(pdf).digest("hex"));
};

if (require.main === module) {
  void main().catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : "Error generando la muestra",
    );

    process.exitCode = 1;
  });
}

export { buildCompatibilitySample };

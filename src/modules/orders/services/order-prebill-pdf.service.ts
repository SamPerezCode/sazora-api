import PDFDocument from "pdfkit";

import {
  decimalToRoundedScaledBigInt,
  scaledBigIntToDecimal,
} from "../../../shared/math/fixed-decimal";

import type { OrderPrebillSnapshot } from "../schemas/order-prebill.schema";

const formatPrebillMoney = (value: string): string => {
  const rounded = scaledBigIntToDecimal(
    decimalToRoundedScaledBigInt(value, 6, 2),
    2,
  );

  const [whole = "0", fraction = "00"] = rounded.split(".");

  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${fraction}`;
};

const buildOrderPrebillPdf = (
  snapshot: OrderPrebillSnapshot,
): Promise<Buffer> =>
  new Promise<Buffer>((resolve, reject) => {
    const width = (snapshot.paperWidth * 72) / 25.4;
    const margin = (4 * 72) / 25.4;

    const document = new PDFDocument({
      size: [width, (297 * 72) / 25.4],
      margins: {
        top: margin,
        bottom: margin,
        left: margin,
        right: margin,
      },
      info: {
        Title: `Precuenta de orden ${snapshot.order.id}`,
        Author: snapshot.business.name,
        CreationDate: new Date(snapshot.issuedAt),
      },
    });

    const chunks: Buffer[] = [];
    const contentWidth = width - margin * 2;

    document.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });

    document.on("error", reject);

    document.on("end", () => {
      resolve(Buffer.concat(chunks));
    });

    const write = (text: string, bold = false, centered = false): void => {
      document
        .font(bold ? "Helvetica-Bold" : "Helvetica")
        .fontSize(snapshot.paperWidth === 58 ? 8 : 9)
        .text(text, {
          width: contentWidth,
          align: centered ? "center" : "left",
        })
        .moveDown(0.35);
    };

    const writePageHeader = (): void => {
      write("PRECUENTA", true, true);
      write("PENDIENTE DE PAGO", true, true);
    };

    try {
      document.on("pageAdded", writePageHeader);

      if (snapshot.logoPngBase64) {
        const logo = Buffer.from(snapshot.logoPngBase64, "base64");

        document.image(logo, margin, document.y, {
          fit: [contentWidth, 50],
          align: "center",
        });

        document.y += 56;
      }

      write(snapshot.business.name, true, true);

      if (snapshot.business.taxId) {
        write(`Identificación: ${snapshot.business.taxId}`, false, true);
      }

      write(snapshot.location.name, false, true);

      if (snapshot.location.address) {
        write(snapshot.location.address, false, true);
      }

      if (snapshot.location.phone) {
        write(`Teléfono: ${snapshot.location.phone}`, false, true);
      }

      writePageHeader();

      write(`Orden: #${snapshot.order.id}`);
      write(`Documento: ${snapshot.id}`);

      const issuedAt = new Intl.DateTimeFormat("es-CO", {
        timeZone: snapshot.business.timezone,
        dateStyle: "short",
        timeStyle: "short",
      }).format(new Date(snapshot.issuedAt));

      write(`Emitida: ${issuedAt}`);
      write(`Zona horaria: ${snapshot.business.timezone}`);
      write(`Moneda: ${snapshot.business.currencyCode}`);

      const serviceLabels = {
        TABLE: "Mesa",
        TAKEAWAY: "Para recoger",
        DELIVERY: "Domicilio",
      } as const;

      write(`Servicio: ${serviceLabels[snapshot.order.serviceType]}`);

      if (snapshot.order.tableName) {
        write(`Mesa: ${snapshot.order.tableName}`);
      }

      if (snapshot.order.customerName) {
        write(`Cliente: ${snapshot.order.customerName}`);
      }

      write("--------------------------------");

      for (const item of snapshot.items) {
        write(item.productName, true);

        write(
          `${item.quantity} x ${formatPrebillMoney(item.unitPrice)}` +
            ` = ${formatPrebillMoney(item.lineTotal)}`,
        );

        if (item.taxName) {
          write(
            `${item.taxName}: ${item.taxRate}%` +
              (item.priceIncludesTax ? " incluido" : ""),
          );
        }

        document.moveDown(0.25);
      }

      write("--------------------------------");

      write(
        `Base antes de impuestos: ` +
          formatPrebillMoney(snapshot.totals.netSubtotal),
      );

      write(`Impuestos: ${formatPrebillMoney(snapshot.totals.taxTotal)}`);

      write(
        `TOTAL PENDIENTE: ${formatPrebillMoney(snapshot.totals.total)}`,
        true,
      );

      write("--------------------------------");
      write("Documento informativo. No acredita un pago.");
      write("Importes correspondientes al momento de emisión.");
      write("Solicita una nueva precuenta si cambia la orden.");

      document.end();
    } catch (error) {
      document.destroy();

      reject(
        error instanceof Error
          ? error
          : new Error("No fue posible generar el PDF de la precuenta"),
      );
    }
  });

export { buildOrderPrebillPdf, formatPrebillMoney };

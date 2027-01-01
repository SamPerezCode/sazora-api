import PDFDocument from "pdfkit";

import {
  decimalToRoundedScaledBigInt,
  scaledBigIntToDecimal,
} from "../../../shared/math/fixed-decimal";

import type { OrderPrebillSnapshot } from "../schemas/order-prebill.schema";
import type { AdvanceReceiptSnapshot } from "../../order-payments/schemas/advance-payment.schema";
import type { SaleReceiptSnapshot } from "../../sales/schemas/sale-receipt.schema";

const formatPrebillMoney = (value: string): string => {
  const rounded = scaledBigIntToDecimal(
    decimalToRoundedScaledBigInt(value, 6, 2),
    2,
  );

  const [whole = "0", fraction = "00"] = rounded.split(".");

  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${fraction}`;
};

type TextBlock = Readonly<{
  kind: "text";
  text: string;
  bold: boolean;
  centered: boolean;
}>;

type LogoBlock = Readonly<{
  kind: "logo";
  image: Buffer;
}>;

type Block = TextBlock | LogoBlock;

type PositionedBlock = Readonly<{
  block: Block;
  y: number;
}>;

interface PageLayout {
  blocks: PositionedBlock[];
  height: number;
}
const buildOrderPrebillPdf = (
  snapshot: OrderPrebillSnapshot | SaleReceiptSnapshot | AdvanceReceiptSnapshot,
): Promise<Buffer> =>
  new Promise<Buffer>((resolve, reject) => {
    const advance =
      snapshot.type === "ADVANCE_PAYMENT_RECEIPT" ? snapshot : null;
    const receipt =
      snapshot.type === "SALE_RECEIPT" || advance
        ? (snapshot as SaleReceiptSnapshot | AdvanceReceiptSnapshot)
        : null;

    const title = advance
      ? "COMPROBANTE DE PAGO"
      : receipt
        ? "COMPROBANTE DE VENTA"
        : "PRECUENTA";

    const stateLabel = receipt ? "" : "PENDIENTE DE PAGO";
    const receiptNumber = advance
      ? `A-${advance.paymentBatchId.padStart(6, "0")}`
      : snapshot.type === "SALE_RECEIPT"
        ? `C-${snapshot.sale.id.padStart(6, "0")}`
        : "";
    const width = (snapshot.paperWidth * 72) / 25.4;
    const margin = (4 * 72) / 25.4;
    const contentWidth = width - margin * 2;
    const maximumHeight = (297 * 72) / 25.4;
    const fontSize = snapshot.paperWidth === 58 ? 8 : 9;

    const gap = 3;

    const logoWidth = Math.min(
      contentWidth,
      ((snapshot.paperWidth === 80 ? 32 : 26) * 72) / 25.4,
    );

    const logoHeight = (12 * 72) / 25.4;
    const blocks: Block[] = [];

    const text = (value: string, bold = false, centered = false): void => {
      blocks.push({
        kind: "text",
        text: value,
        bold,
        centered,
      });
    };

    const document = new PDFDocument({
      autoFirstPage: false,
      info: {
        Title: receipt ? `${title} ${receiptNumber}` : title,
        Author: snapshot.business.name,
        CreationDate: new Date(snapshot.issuedAt),
      },
    });

    const measure = new PDFDocument({
      size: [width, maximumHeight],
      margin,
    });

    // Este documento auxiliar solo mide el texto.
    measure.resume();

    const chunks: Buffer[] = [];

    document.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });

    document.on("error", reject);

    document.on("end", () => {
      resolve(Buffer.concat(chunks));
    });

    try {
      if (snapshot.logoPngBase64) {
        blocks.push({
          kind: "logo",
          image: Buffer.from(snapshot.logoPngBase64, "base64"),
        });
      }

      text(snapshot.business.name, true, true);

      if (snapshot.business.taxId) {
        text(`Identificación: ${snapshot.business.taxId}`, false, true);
      }

      text(snapshot.location.name, false, true);

      if (snapshot.location.address) {
        text(snapshot.location.address, false, true);
      }

      if (snapshot.location.phone) {
        text(`Teléfono: ${snapshot.location.phone}`, false, true);
      }

      text(title, true, true);
      if (stateLabel) text(stateLabel, true, true);

      if (receipt) {
        text(`Comprobante N.º ${receiptNumber}`, true);
        if (snapshot.type === "SALE_RECEIPT")
          text(`Atendido por: ${snapshot.sale.soldBy}`);
      }

      const documentDate =
        snapshot.type === "SALE_RECEIPT"
          ? snapshot.sale.soldAt
          : snapshot.issuedAt;

      const formattedDate = new Intl.DateTimeFormat("es-CO", {
        timeZone: snapshot.business.timezone,
        dateStyle: "short",
        timeStyle: "short",
      }).format(new Date(documentDate));

      text(`Fecha: ${formattedDate}`);
      text(`Moneda: ${snapshot.business.currencyCode}`);

      const services = {
        TABLE: "Mesa",
        TAKEAWAY: "Para recoger",
        DELIVERY: "Domicilio",
      } as const;

      text(`Servicio: ${services[snapshot.order.serviceType]}`);

      if (snapshot.order.tableName) {
        text(`Mesa: ${snapshot.order.tableName}`);
      }

      if (snapshot.order.customerName) {
        text(`Cliente: ${snapshot.order.customerName}`);
      }

      if (snapshot.order.customerPhone)
        text(`Contacto: ${snapshot.order.customerPhone}`);
      const customerAddress =
        snapshot.order.deliveryAddress ?? snapshot.order.customerAddress;
      if (customerAddress)
        text(
          `${snapshot.order.serviceType === "DELIVERY" ? "Dirección de entrega" : "Dirección del cliente"}: ${customerAddress}`,
        );
      if (snapshot.order.customerEmail)
        text(`Correo del cliente: ${snapshot.order.customerEmail}`);

      if (advance) {
        text(`Pedido N.º ${advance.order.id}`);
        text("No es una factura electrónica.");
      }
      text(
        "-".repeat(
          Math.floor(
            contentWidth /
              measure.font("Helvetica").fontSize(fontSize).widthOfString("-"),
          ),
        ),
      );

      for (const item of snapshot.items) {
        text(item.productName, true);

        text(
          `${item.quantity} x ${formatPrebillMoney(item.unitPrice)}` +
            ` = ${formatPrebillMoney(item.lineTotal)}`,
        );

        if (item.taxName) {
          text(
            `${item.taxName}: ${Number(item.taxRate)}%` +
              (item.priceIncludesTax ? " incluido" : ""),
          );
        }
      }

      text(
        "-".repeat(
          Math.floor(
            contentWidth /
              measure.font("Helvetica").fontSize(fontSize).widthOfString("-"),
          ),
        ),
      );

      text(
        `Base antes de impuestos: ` +
          formatPrebillMoney(snapshot.totals.netSubtotal),
      );

      text(`Impuestos: ${formatPrebillMoney(snapshot.totals.taxTotal)}`);

      if (receipt) {
        text(`Descuentos: ${formatPrebillMoney(receipt.totals.discountTotal)}`);

        text(`Propina: ${formatPrebillMoney(receipt.totals.tipTotal)}`);
      }
      text(
        `${receipt ? "TOTAL" : "TOTAL PENDIENTE"}: ` +
          formatPrebillMoney(snapshot.totals.total),
        true,
      );

      text(
        "-".repeat(
          Math.floor(
            contentWidth /
              measure.font("Helvetica").fontSize(fontSize).widthOfString("-"),
          ),
        ),
      );
      if (receipt) {
        text("PAGOS", true);

        for (const payment of receipt.payments) {
          text(
            `${payment.paymentMethodName}: ` +
              formatPrebillMoney(payment.amount),
          );

          if (payment.reference) {
            text(`Referencia: ${payment.reference}`);
          }

          if (payment.paymentType === "CASH") {
            text(
              "Efectivo entregado: " +
                formatPrebillMoney(payment.tenderedAmount),
            );

            text("Cambio: " + formatPrebillMoney(payment.changeAmount));
          }
        }

        text("Total aplicado: " + formatPrebillMoney(receipt.totals.paidTotal));

        text("Cambio total: " + formatPrebillMoney(receipt.totals.changeTotal));

        text("Gracias por su compra.", false, true);
      } else {
        text("Documento informativo. No acredita un pago.");
        text("Importes correspondientes al momento de emisión.");
        text("Solicita una nueva precuenta si cambia la orden.");
      }

      const heightOf = (block: Block): number => {
        if (block.kind === "logo") {
          return logoHeight;
        }

        return measure
          .font(block.bold ? "Helvetica-Bold" : "Helvetica")
          .fontSize(fontSize)
          .heightOfString(block.text, {
            width: contentWidth,
            lineGap: 0,
            paragraphGap: 0,
          });
      };

      const pages: PageLayout[] = [];

      let page: PageLayout = {
        blocks: [],
        height: margin,
      };

      let y = margin;

      const append = (block: Block, height: number): void => {
        page.blocks.push({ block, y });
        y += height + gap;
        page.height = y + margin + 4;
      };

      const continuation: TextBlock = {
        kind: "text",
        text:
          `${title}${receiptNumber ? ` ${receiptNumber}` : ""}` +
          (stateLabel ? `\n${stateLabel}` : ""),
        bold: true,
        centered: true,
      };

      for (const block of blocks) {
        const height = heightOf(block);

        if (height + margin * 2 + gap + 4 > maximumHeight) {
          throw new Error("Un bloque de la precuenta supera el alto de página");
        }

        if (y + height + gap + margin + 4 > maximumHeight) {
          pages.push(page);

          page = {
            blocks: [],
            height: margin,
          };

          y = margin;

          append(continuation, heightOf(continuation));

          if (y + height + gap + margin + 4 > maximumHeight) {
            throw new Error("Un bloque no cabe después de la cabecera");
          }
        }

        append(block, height);
      }

      pages.push(page);
      measure.end();

      for (const layout of pages) {
        document.addPage({
          size: [width, Math.max(80, layout.height)],
          margins: {
            top: margin,
            bottom: margin,
            left: margin,
            right: margin,
          },
        });

        for (const { block, y: blockY } of layout.blocks) {
          if (block.kind === "logo") {
            document.image(block.image, (width - logoWidth) / 2, blockY, {
              fit: [logoWidth, logoHeight],
              align: "center",
              valign: "center",
            });
          } else {
            document
              .font(block.bold ? "Helvetica-Bold" : "Helvetica")
              .fontSize(fontSize)
              .text(block.text, margin, blockY, {
                width: contentWidth,
                align: block.centered ? "center" : "left",
                lineGap: 0,
                paragraphGap: 0,
              });
          }
        }
      }

      document.end();
    } catch (error) {
      measure.destroy();
      document.destroy();

      reject(
        error instanceof Error
          ? error
          : new Error("No fue posible generar el PDF de la precuenta"),
      );
    }
  });

export { buildOrderPrebillPdf, formatPrebillMoney };

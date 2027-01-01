import PDFDocument from "pdfkit";

import type { KitchenTicketPrint } from "../kitchen-ticket-print.types";

type PdfBlock = Readonly<{
  text: string;
  bold: boolean;
  centered: boolean;
}>;

interface PdfPage {
  blocks: { block: PdfBlock; y: number }[];
  height: number;
  hasLogo: boolean;
}

const buildKitchenTicketPrintPdf = (
  print: KitchenTicketPrint,
  paperWidth: 58 | 80,
): Promise<Buffer> =>
  new Promise<Buffer>((resolve, reject) => {
    const snapshot = print.contentSnapshot;
    const width = (paperWidth * 72) / 25.4;
    const margin = (4 * 72) / 25.4;
    const contentWidth = width - margin * 2;
    const maximumHeight = (297 * 72) / 25.4;
    const fontSize = paperWidth === 58 ? 9 : 10;
    const gap = 4;
    const logoWidth = ((paperWidth === 58 ? 26 : 32) * 72) / 25.4;
    const logoHeight = (12 * 72) / 25.4;

    const isReprint = print.printType === "REPRINT";
    const isUpdatedSummary =
      print.printType === "MODIFICATION" || print.ticketVersion > 1;

    const title = isReprint
      ? "REIMPRESION DE COMANDA"
      : isUpdatedSummary
        ? "COMANDA MODIFICADA"
        : "COMANDA INICIAL";

    const warning = isReprint
      ? "COPIA: no duplicar la preparacion."
      : isUpdatedSummary
        ? "RESUMEN COMPLETO ACTUALIZADO. Incluye productos anteriores; no es una adicion."
        : "Contenido guardado al registrar la comanda.";

    const document = new PDFDocument({
      autoFirstPage: false,
      info: {
        Title: `${title} ${print.kitchenTicketId}`,
        Author: snapshot.businessName,
        CreationDate: new Date(print.createdAt),
      },
    });

    const measure = new PDFDocument({
      size: [width, maximumHeight],
      margin,
    });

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
      const blocks: PdfBlock[] = [];

      const text = (value: string, bold = false, centered = false): void => {
        blocks.push({ text: value, bold, centered });
      };

      text(snapshot.businessName, true, true);
      text(title, true, true);
      text(`Area: ${snapshot.preparationAreaName}`, true);

      text(
        `Pedido #${snapshot.orderId} - Comanda #${snapshot.kitchenTicketId}`,
      );

      text(`Version: ${print.ticketVersion} - Registro: ${print.id}`);
      text(warning, true);

      if (isReprint && isUpdatedSummary) {
        text(
          "Resumen completo de la version original, no solo las adiciones.",
          true,
        );
      }

      const services = {
        TABLE: "Mesa",
        TAKEAWAY: "Para recoger",
        DELIVERY: "Domicilio",
      } as const;

      text(`Servicio: ${services[snapshot.serviceType]}`);

      if (snapshot.customer?.name)
        text(`Cliente: ${snapshot.customer.name}`, true);
      if (snapshot.customer?.phone)
        text(`Teléfono del cliente: ${snapshot.customer.phone}`);
      if (snapshot.customer?.address)
        text(
          `${snapshot.serviceType === "DELIVERY" ? "Dirección de entrega" : "Dirección del cliente"}: ${snapshot.customer.address}`,
        );
      if (snapshot.customer?.email)
        text(`Correo del cliente: ${snapshot.customer.email}`);

      if (snapshot.restaurantTableName || snapshot.restaurantTableCode) {
        text(
          `Mesa: ${
            snapshot.restaurantTableName ?? snapshot.restaurantTableCode
          }`,
          true,
        );
      }

      const formatDate = (value: Date | string): string =>
        new Intl.DateTimeFormat("es-CO", {
          timeZone: "America/Bogota",
          dateStyle: "short",
          timeStyle: "short",
        }).format(new Date(value));

      text(`Contenido: ${formatDate(snapshot.generatedAt)} (Bogotá)`);
      text(`Registro: ${formatDate(print.createdAt)} (Bogotá)`);

      if (print.reason) {
        text(`Motivo: ${print.reason}`);
      }

      if (snapshot.orderNotes) {
        text(`NOTAS DEL PEDIDO: ${snapshot.orderNotes}`, true);
      }

      text(
        "-".repeat(
          Math.floor(
            contentWidth /
              measure.font("Helvetica").fontSize(fontSize).widthOfString("-"),
          ),
        ),
      );

      const statuses = {
        PENDING: "Pendiente",
        IN_PREPARATION: "En preparacion",
        READY: "Listo",
        DELIVERED: "Entregado",
        CANCELLED: "CANCELADO - NO PREPARAR",
      } as const;

      for (const item of snapshot.items) {
        text(`${item.quantity} x ${item.productName}`, true);

        text(`Estado guardado: ${statuses[item.preparationStatus]}`);

        if (item.notes) {
          text(`NOTA: ${item.notes}`, true);
        }

        text(
          "-".repeat(
            Math.floor(
              contentWidth /
                measure.font("Helvetica").fontSize(fontSize).widthOfString("-"),
            ),
          ),
        );
      }

      if (snapshot.kitchenTicketFooter) {
        text(snapshot.kitchenTicketFooter, false, true);
      }

      text("Copia del registro. Consulta el estado actual en Sazora.");

      const heightOf = (block: PdfBlock): number =>
        measure
          .font(block.bold ? "Helvetica-Bold" : "Helvetica")
          .fontSize(fontSize)
          .heightOfString(block.text, {
            width: contentWidth,
            lineGap: 0,
            paragraphGap: 0,
          });

      const continuation: PdfBlock = {
        text:
          `${title}\n` +
          `Pedido #${snapshot.orderId} - Version ${print.ticketVersion}\n` +
          warning,
        bold: true,
        centered: false,
      };

      const pages: PdfPage[] = [];

      let page: PdfPage = {
        blocks: [],
        height: margin,
        hasLogo: Boolean(snapshot.logoPngBase64),
      };

      let y = margin + (page.hasLogo ? logoHeight + gap : 0);

      const append = (block: PdfBlock, height: number): void => {
        page.blocks.push({ block, y });
        y += height + gap;
        page.height = y + margin + 4;
      };

      for (const block of blocks) {
        const height = heightOf(block);

        if (
          height + heightOf(continuation) + margin * 2 + gap * 2 + 4 >
          maximumHeight
        ) {
          throw new Error("Un bloque de la comanda supera el alto disponible");
        }

        if (y + height + gap + margin + 4 > maximumHeight) {
          pages.push(page);

          page = {
            blocks: [],
            height: margin,
            hasLogo: false,
          };

          y = margin;
          append(continuation, heightOf(continuation));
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

        if (layout.hasLogo && snapshot.logoPngBase64) {
          document.image(
            Buffer.from(snapshot.logoPngBase64, "base64"),
            (width - logoWidth) / 2,
            margin,
            {
              fit: [logoWidth, logoHeight],
              align: "center",
              valign: "center",
            },
          );
        }

        for (const { block, y: blockY } of layout.blocks) {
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

      document.end();
    } catch (error) {
      measure.destroy();
      document.destroy();

      reject(
        error instanceof Error
          ? error
          : new Error("No fue posible generar el PDF de la comanda"),
      );
    }
  });

export { buildKitchenTicketPrintPdf };

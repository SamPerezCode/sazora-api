import { z } from "zod";

const updateEmployeeSchema = z
  .object({
    fullName: z
      .string()
      .trim()
      .min(1, "El nombre es obligatorio")
      .max(150, "El nombre no puede superar 150 caracteres")
      .optional(),

    email: z
      .string()
      .trim()
      .toLowerCase()
      .email("El correo electrónico no es válido")
      .max(254, "El correo no puede superar 254 caracteres")
      .optional(),
    password: z
      .string()
      .min(12, "Usa al menos 12 caracteres")
      .refine(
        (value) => Buffer.byteLength(value, "utf8") <= 72,
        "La contraseña supera 72 bytes",
      )
      .optional(),
    passwordConfirmation: z.string().optional(),
  })
  .strict()
  .refine(
    ({ fullName, email, password }) =>
      fullName !== undefined || email !== undefined || password !== undefined,
    {
      message: "Debes enviar al menos un campo para actualizar",
    },
  )
  .superRefine((value, context) => {
    if (
      value.password !== undefined &&
      value.password !== value.passwordConfirmation
    )
      context.addIssue({
        code: "custom",
        path: ["passwordConfirmation"],
        message: "Las contraseñas no coinciden",
      });
    if (
      value.password === undefined &&
      value.passwordConfirmation !== undefined
    )
      context.addIssue({
        code: "custom",
        path: ["password"],
        message: "Indica la nueva contraseña",
      });
  });

type UpdateEmployeeInput = z.infer<typeof updateEmployeeSchema>;

export { updateEmployeeSchema };
export type { UpdateEmployeeInput };

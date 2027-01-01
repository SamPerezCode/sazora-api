import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";

import { databasePool } from "../../../database/pool";

type EmployeeIdentityRow = RowDataPacket & {
  userId: string;
};

type MembershipCountRow = RowDataPacket & {
  membershipCount: string;
};

type UpdateEmployeeData = Readonly<{
  fullName: string | undefined;
  email: string | undefined;
  passwordHash: string | undefined;
}>;

type UpdateEmployeeRecordResult =
  | Readonly<{
      kind: "UPDATED";
    }>
  | Readonly<{
      kind: "EMPLOYEE_NOT_FOUND";
    }>
  | Readonly<{
      kind: "SHARED_IDENTITY_NOT_EDITABLE";
    }>;

const updateEmployeeRecord = async (
  businessId: string,
  employeeMembershipId: string,
  data: UpdateEmployeeData,
): Promise<UpdateEmployeeRecordResult> => {
  const connection = await databasePool.getConnection();

  try {
    await connection.beginTransaction();

    const [identityRows] = await connection.execute<EmployeeIdentityRow[]>(
      `
        SELECT
          CAST(u.id AS CHAR) AS userId
        FROM business_memberships AS bm
        INNER JOIN users AS u
          ON u.id = bm.user_id
        WHERE
          bm.business_id = ?
          AND bm.id = ?
        LIMIT 1
        FOR UPDATE
      `,
      [businessId, employeeMembershipId],
    );

    const identity = identityRows[0];

    if (!identity) {
      await connection.rollback();

      return {
        kind: "EMPLOYEE_NOT_FOUND",
      };
    }

    const [membershipCountRows] = await connection.execute<
      MembershipCountRow[]
    >(
      `
          SELECT
            CAST(COUNT(*) AS CHAR) AS membershipCount
          FROM business_memberships
          WHERE user_id = ?
        `,
      [identity.userId],
    );

    const membershipCount = Number(
      membershipCountRows[0]?.membershipCount ?? 0,
    );

    if (membershipCount > 1) {
      await connection.rollback();

      return {
        kind: "SHARED_IDENTITY_NOT_EDITABLE",
      };
    }

    await connection.execute<ResultSetHeader>(
      `
        UPDATE users
        SET
          full_name = COALESCE(?, full_name),
          email = COALESCE(?, email),
          password_hash = COALESCE(?, password_hash),
          auth_version = auth_version + ?
        WHERE id = ?
      `,
      [
        data.fullName ?? null,
        data.email ?? null,
        data.passwordHash ?? null,
        data.passwordHash === undefined ? 0 : 1,
        identity.userId,
      ],
    );

    if (data.passwordHash !== undefined || data.email !== undefined) {
      await connection.execute(
        `UPDATE password_reset_tokens SET invalidated_at=UTC_TIMESTAMP(3)
         WHERE user_id=? AND used_at IS NULL AND invalidated_at IS NULL`,
        [identity.userId],
      );
    }

    await connection.commit();

    return {
      kind: "UPDATED",
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export { updateEmployeeRecord };
export type { UpdateEmployeeData, UpdateEmployeeRecordResult };

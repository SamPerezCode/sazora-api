import { AppError } from "../../../shared/errors/app-error";
import { findLocationById } from "../../locations/repositories/location.repository";
import type {
  CashRegister,
  CashRegisterFilters,
  CreateCashRegisterData,
} from "../cash-register.types";
import {
  findCashRegisterByLocationAndCode,
  findCashRegisters,
  insertCashRegister,
  updateCashRegisterNameById,
  findCashRegisterById,
} from "../repositories/cash-register.repository";
import type {
  CreateCashRegisterInput,
  RenameCashRegisterInput,
} from "../schemas/cash-register.schema";

const listCashRegisters = async (
  businessId: string,
  filters: CashRegisterFilters,
): Promise<CashRegister[]> => findCashRegisters(businessId, filters);

const createCashRegister = async (
  businessId: string,
  input: CreateCashRegisterInput,
): Promise<CashRegister> => {
  const location = await findLocationById(businessId, input.locationId);

  if (!location?.isActive) {
    throw new AppError(
      "La ubicación no existe o está inactiva",
      404,
      "LOCATION_NOT_AVAILABLE",
    );
  }

  if (!location.isSalesLocation) {
    throw new AppError(
      "La ubicación no está habilitada para ventas",
      409,
      "LOCATION_NOT_SALES_ENABLED",
    );
  }

  const existingCashRegister = await findCashRegisterByLocationAndCode(
    businessId,
    input.locationId,
    input.code,
  );

  if (existingCashRegister) {
    throw new AppError(
      "Ya existe una caja con este código en la ubicación",
      409,
      "CASH_REGISTER_CODE_CONFLICT",
    );
  }

  const data: CreateCashRegisterData = {
    locationId: input.locationId,
    code: input.code,
    name: input.name,
  };

  return insertCashRegister(businessId, data);
};

const getCashRegister = async (
  businessId: string,
  cashRegisterId: string,
): Promise<CashRegister> => {
  const current = await findCashRegisterById(businessId, cashRegisterId);
  if (!current) {
    throw new AppError("La caja no existe", 404, "CASH_REGISTER_NOT_FOUND");
  }
  return current;
};

const renameCashRegister = async (
  businessId: string,
  cashRegisterId: string,
  input: RenameCashRegisterInput,
): Promise<CashRegister> => {
  const updated = await updateCashRegisterNameById(
    businessId,
    cashRegisterId,
    input.name,
  );
  if (!updated) {
    throw new AppError("La caja no existe", 404, "CASH_REGISTER_NOT_FOUND");
  }
  return updated;
};

export {
  createCashRegister,
  listCashRegisters,
  getCashRegister,
  renameCashRegister,
};

import { describe, expect, it } from "vitest";
import {
  categoryPreferenceKey,
  emailNotificationTypes,
  isNotificationType,
  notificationCategories,
  notificationCategory,
  notificationTypeLabels,
  notificationTypes,
  typesInCategory,
} from "./notifications";

describe("notification catalog", () => {
  it("assigns every type to a known category and a label", () => {
    for (const type of notificationTypes) {
      expect(notificationCategories).toContain(notificationCategory(type));
      expect(notificationTypeLabels[type]).toBeTruthy();
    }
  });

  it("emails only the documented types and never internal-only events", () => {
    expect(emailNotificationTypes.has("invoice.issued")).toBe(true);
    expect(emailNotificationTypes.has("settlement.completed")).toBe(true);
    expect(emailNotificationTypes.has("security.new_sign_in")).toBe(true);
    expect(emailNotificationTypes.has("reconciliation.discrepancy_detected")).toBe(false);
    expect(emailNotificationTypes.has("account.created")).toBe(false);
  });

  it("rejects unknown types and groups types by category", () => {
    expect(isNotificationType("payment.received")).toBe(true);
    expect(isNotificationType("payment.anything")).toBe(false);
    expect(typesInCategory("settlement")).toEqual([
      "settlement.requested",
      "settlement.processing",
      "settlement.completed",
      "settlement.failed",
    ]);
    expect(categoryPreferenceKey.account).toBeNull();
  });
});

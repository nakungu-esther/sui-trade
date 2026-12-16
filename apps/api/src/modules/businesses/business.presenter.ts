import type {
  BusinessInvitationProfile,
  BusinessMemberProfile,
  BusinessProfile,
  BusinessWalletProfile,
  VerificationDocumentProfile,
  VerificationProfile,
} from "@suitrade/types";
import type { BusinessRole } from "@suitrade/shared";

type BusinessRow = {
  id: string;
  businessName: string;
  registrationNumber: string | null;
  businessType: string;
  country: string;
  addressLine: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  description: string | null;
  verificationStatus: BusinessProfile["verificationStatus"];
  ownerId: string;
  createdAt: Date;
  updatedAt: Date;
};

export function toBusinessProfile(business: BusinessRow, viewerRole: BusinessRole): BusinessProfile {
  return {
    id: business.id,
    businessName: business.businessName,
    registrationNumber: business.registrationNumber,
    businessType: business.businessType,
    country: business.country.trim(),
    businessAddress: business.addressLine,
    contactEmail: business.email,
    contactPhone: business.phone,
    website: business.website,
    description: business.description,
    verificationStatus: business.verificationStatus,
    ownerId: business.ownerId,
    viewerRole,
    createdAt: business.createdAt.toISOString(),
    updatedAt: business.updatedAt.toISOString(),
  };
}

export function toMemberProfile(member: {
  id: string;
  userId: string;
  role: BusinessRole;
  createdAt: Date;
  user: { fullName: string; email: string };
}): BusinessMemberProfile {
  return {
    id: member.id,
    userId: member.userId,
    fullName: member.user.fullName,
    email: member.user.email,
    role: member.role,
    createdAt: member.createdAt.toISOString(),
  };
}

export function toInvitationProfile(invitation: {
  id: string;
  email: string;
  role: BusinessRole;
  expiresAt: Date;
  acceptedAt: Date | null;
  declinedAt: Date | null;
  createdAt: Date;
}): BusinessInvitationProfile {
  return {
    id: invitation.id,
    email: invitation.email,
    role: invitation.role,
    expiresAt: invitation.expiresAt.toISOString(),
    acceptedAt: invitation.acceptedAt?.toISOString() ?? null,
    declinedAt: invitation.declinedAt?.toISOString() ?? null,
    createdAt: invitation.createdAt.toISOString(),
  };
}

export function toWalletProfile(wallet: {
  id: string;
  walletAddress: string;
  network: string;
  label: string | null;
  isVerified: boolean;
  createdAt: Date;
}): BusinessWalletProfile {
  return {
    id: wallet.id,
    walletAddress: wallet.walletAddress,
    network: wallet.network === "mainnet" ? "mainnet" : "testnet",
    label: wallet.label,
    isVerified: wallet.isVerified,
    createdAt: wallet.createdAt.toISOString(),
  };
}

export type DocumentRow = {
  id: string;
  fileName: string;
  contentType: string;
  category: string;
  scanStatus: string;
  sizeBytes: number | null;
  uploadedAt: Date | null;
  verificationId: string | null;
};

export function toDocumentProfile(document: DocumentRow): VerificationDocumentProfile {
  return {
    id: document.id,
    fileName: document.fileName,
    contentType: document.contentType,
    category: document.category,
    scanStatus: document.scanStatus,
    sizeBytes: document.sizeBytes,
    uploadedAt: document.uploadedAt?.toISOString() ?? null,
    submitted: document.verificationId !== null,
  };
}

export function toVerificationProfile(input: {
  status: VerificationProfile["status"];
  submission: {
    id: string;
    registrationNumber: string | null;
    businessAddress: string;
    contactEmail: string;
    contactPhone: string;
    website: string | null;
    description: string | null;
    rejectionReason: string | null;
    requestedInformation: string | null;
    reviewedAt: Date | null;
    reviewerUserId: string | null;
    createdAt: Date;
    documents: DocumentRow[];
  } | null;
}): VerificationProfile {
  return {
    status: input.status,
    // Only a reviewer's approval counts. Submissions and simulated provider results do not.
    verified: input.status === "APPROVED",
    submission: input.submission
      ? {
          id: input.submission.id,
          registrationNumber: input.submission.registrationNumber,
          businessAddress: input.submission.businessAddress,
          contactEmail: input.submission.contactEmail,
          contactPhone: input.submission.contactPhone,
          website: input.submission.website,
          description: input.submission.description,
          documents: input.submission.documents.map(toDocumentProfile),
          rejectionReason: input.submission.rejectionReason,
          requestedInformation: input.submission.requestedInformation,
          reviewedAt: input.submission.reviewedAt?.toISOString() ?? null,
          reviewerUserId: input.submission.reviewerUserId,
          createdAt: input.submission.createdAt.toISOString(),
        }
      : null,
  };
}

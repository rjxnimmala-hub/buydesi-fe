import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, fetchEnvelope } from '@/lib/api';
import type {
  SupportCategory,
  SupportMessageChannel,
  SupportResolutionAction,
  SupportTicket,
  TicketDetailResponse,
  TicketsListMeta,
  TicketsListQuery,
} from './types';

export interface CreateTicketPayload {
  category: SupportCategory;
  subject: string;
  description: string;
  orderId?: string;
  attachments?: string[];
}

export const ticketKeys = {
  all: ['tickets'] as const,
  list: (q: TicketsListQuery) => ['tickets', 'list', q] as const,
  detail: (id: string) => ['tickets', 'detail', id] as const,
};

interface TicketsListResult {
  items: SupportTicket[];
  meta: TicketsListMeta;
}

const fetchTicketsList = async (q: TicketsListQuery): Promise<TicketsListResult> => {
  const params = new URLSearchParams();
  if (q.status) params.set('status', q.status);
  if (q.category) params.set('category', q.category);
  if (q.escalationLevel) params.set('escalationLevel', q.escalationLevel);
  if (q.clusterId) params.set('clusterId', q.clusterId);
  if (q.assignedTo) params.set('assignedTo', q.assignedTo);
  if (q.q) params.set('q', q.q);
  if (q.sort) params.set('sort', q.sort);
  params.set('page', String(q.page));
  params.set('limit', String(q.limit));
  const { data, meta } = await fetchEnvelope<SupportTicket[]>(
    `/support/tickets?${params.toString()}`,
  );
  return {
    items: data,
    meta: (meta as TicketsListMeta | undefined) ?? {
      total: data.length,
      page: q.page,
      limit: q.limit,
    },
  };
};

export const useTicketsList = (q: TicketsListQuery) =>
  useQuery({ queryKey: ticketKeys.list(q), queryFn: () => fetchTicketsList(q) });

export const useTicket = (id: string | undefined) =>
  useQuery({
    queryKey: id ? ticketKeys.detail(id) : ['tickets', 'detail', 'none'],
    queryFn: () => api.get<TicketDetailResponse>(`/support/tickets/${id}`),
    enabled: Boolean(id),
  });

// ─── Mutations ────────────────────────────────────────────────────────────

const invalidate = (qc: ReturnType<typeof useQueryClient>, id: string) => {
  qc.invalidateQueries({ queryKey: ticketKeys.all });
  qc.invalidateQueries({ queryKey: ticketKeys.detail(id) });
};

export const useCreateTicket = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateTicketPayload) =>
      api.post<SupportTicket>('/support/tickets', payload),
    onSuccess: () => qc.invalidateQueries({ queryKey: ticketKeys.all }),
  });
};

export interface CreateTicketOnBehalfPayload extends CreateTicketPayload {
  /** The buyer or seller whose complaint this is — the ticket is filed to them. */
  raisedBy: string;
}

/**
 * Staff opening a ticket for whoever complained. The plain create endpoint only
 * accepts buyers and sellers, so an admin acting on a bad review has to go
 * through this one — the ticket still belongs to the person who complained.
 */
export const useCreateTicketOnBehalf = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateTicketOnBehalfPayload) =>
      api.post<SupportTicket>('/support/tickets/on-behalf', payload),
    onSuccess: () => qc.invalidateQueries({ queryKey: ticketKeys.all }),
  });
};

export const useClaimTicket = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, notes }: { id: string; notes?: string }) =>
      api.put<SupportTicket>(`/support/tickets/${id}/claim`, { notes }),
    onSuccess: (_, v) => invalidate(qc, v.id),
  });
};

export const useResolveTicket = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      action,
      notes,
    }: {
      id: string;
      action: SupportResolutionAction;
      notes?: string;
    }) => api.put<SupportTicket>(`/support/tickets/${id}/resolve`, { action, notes }),
    onSuccess: (_, v) => invalidate(qc, v.id),
  });
};

export const useEscalateTicket = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, notes }: { id: string; notes: string }) =>
      api.put<SupportTicket>(`/support/tickets/${id}/escalate`, { notes }),
    onSuccess: (_, v) => invalidate(qc, v.id),
  });
};

export const useForceRefundTicket = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      amountInr,
      notes,
    }: {
      id: string;
      amountInr?: number;
      notes?: string;
    }) => api.put<SupportTicket>(`/support/tickets/${id}/refund`, { amountInr, notes }),
    onSuccess: (_, v) => invalidate(qc, v.id),
  });
};

export const useScheduleReversePickup = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id }: { id: string }) =>
      api.post<SupportTicket>(`/support/tickets/${id}/reverse-pickup`),
    onSuccess: (_, v) => invalidate(qc, v.id),
  });
};

/** Super-tier override of a prior decision (story 1.17). */
export const useOverrideTicket = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status, reason }: { id: string; status: string; reason: string }) =>
      api.put<SupportTicket>(`/support/tickets/${id}/override`, { status, reason }),
    onSuccess: (_, v) => invalidate(qc, v.id),
  });
};

/**
 * One reply, text and files together.
 *
 * The files are already in S3 by the time this runs; what travels here is the
 * keys plus the names the sender gave them, so the message and its
 * attachments arrive as one thing. Before this they were two requests, which
 * is why a reply's photos ended up in a shared pile rather than on the reply.
 */
export const usePostTicketMessage = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      body,
      internal,
      channel,
      attachments,
    }: {
      id: string;
      body: string;
      internal: boolean;
      channel?: SupportMessageChannel;
      attachments?: Array<{
        s3Key: string;
        fileName: string;
        contentType: string;
        sizeBytes?: number | null;
      }>;
    }) =>
      api.post<SupportTicket>(`/support/tickets/${id}/messages`, {
        body,
        internal,
        channel,
        ...(attachments?.length ? { attachments } : {}),
      }),
    onSuccess: (_, v) => invalidate(qc, v.id),
  });
};

/**
 * Short-lived signed URL to view one attachment. The uploads bucket is not
 * publicly readable, so the stored key alone cannot be rendered.
 */
export const useTicketAttachmentUrl = (ticketId: string, s3Key: string) =>
  useQuery({
    queryKey: ['tickets', 'attachment-url', ticketId, s3Key],
    queryFn: () =>
      api.get<{ url: string }>(
        `/support/tickets/${ticketId}/attachment-url?s3Key=${encodeURIComponent(s3Key)}`,
      ),
    // Signed URLs are short-lived; refetch well before they lapse.
    staleTime: 4 * 60 * 1000,
    enabled: Boolean(ticketId && s3Key),
  });

// ─── Attachments: upload ──────────────────────────────────────────────────
//
// Both endpoints are keyed by ticket id, so a file cannot be uploaded before
// the ticket it belongs to exists. Raising a ticket with files is therefore two
// phases — create, then attach — and the ticket survives a failed upload.

interface PresignedAttachmentUpload {
  url: string;
  headers?: Record<string, string>;
  fields?: Record<string, string>;
  s3Key?: string;
  key?: string;
}

/** Signed PUT URL for one file on an existing ticket. */
export const useTicketAttachmentUploadUrl = () =>
  useMutation({
    mutationFn: ({
      ticketId,
      contentType,
      ext,
    }: {
      ticketId: string;
      contentType: string;
      ext?: string;
    }) =>
      api.post<PresignedAttachmentUpload>(
        `/support/tickets/${ticketId}/attachment-upload-url`,
        { contentType, ...(ext ? { ext } : {}) },
      ),
  });

/**
 * Records an uploaded key against the ticket's original request. S3 does not
 * tell us the PUT happened; we do.
 *
 * The name goes with it — the key is a uuid, so without it the ticket shows
 * "attachment.jpg" where the person had a file called "cracked-lid.jpg".
 */
export const useAppendTicketAttachment = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      ticketId,
      ...file
    }: {
      ticketId: string;
      s3Key: string;
      fileName?: string;
      contentType?: string;
      sizeBytes?: number;
    }) => api.post<SupportTicket>(`/support/tickets/${ticketId}/attachments`, file),
    onSuccess: (_, v) => invalidate(qc, v.ticketId),
  });
};

/**
 * Effective assignee user id for display.
 *
 * Prefers explicit `ticket.assignedTo`. If a ticket has not been formally
 * claimed on paper yet but a staff member has already replied (or acted in
 * history), falls back to the latest staff responder so the queue does not
 * misleadingly show "Unassigned".
 */
export const resolveTicketAssigneeId = (
  ticket: Pick<SupportTicket, 'assignedTo' | 'raisedBy' | 'messages' | 'history'>,
): string | null => {
  if (ticket.assignedTo) return ticket.assignedTo;

  const msgs = ticket.messages ?? [];
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (msgs[i].authorRole === 'STAFF' && msgs[i].authorId) {
      return msgs[i].authorId;
    }
  }

  const events = ticket.history ?? [];
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const by = events[i].byUserId;
    if (by && by !== ticket.raisedBy) {
      return by;
    }
  }

  return null;
};

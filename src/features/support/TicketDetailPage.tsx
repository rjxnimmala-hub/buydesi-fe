import { useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';

import Box from '@mui/material/Box';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Card from '@mui/material/Card';
import Grid from '@mui/material/Unstable_Grid2';
import Stack from '@mui/material/Stack';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import Divider from '@mui/material/Divider';
import Skeleton from '@mui/material/Skeleton';
import Tooltip from '@mui/material/Tooltip';
import MenuItem from '@mui/material/MenuItem';
import Checkbox from '@mui/material/Checkbox';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import CardHeader from '@mui/material/CardHeader';
import CardContent from '@mui/material/CardContent';
import DialogTitle from '@mui/material/DialogTitle';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import FormControlLabel from '@mui/material/FormControlLabel';
import Timeline from '@mui/lab/Timeline';
import TimelineDot from '@mui/lab/TimelineDot';
import TimelineContent from '@mui/lab/TimelineContent';
import TimelineSeparator from '@mui/lab/TimelineSeparator';
import TimelineConnector from '@mui/lab/TimelineConnector';
import TimelineItem, { timelineItemClasses } from '@mui/lab/TimelineItem';
import LoadingButton from '@mui/lab/LoadingButton';
import { alpha } from '@mui/material/styles';

import { useAuth } from '@/lib/auth';
import { varAlpha } from '@/theme/styles';
import { formatInr } from '@/lib/format';
import { fDateTime } from '@/utils/format-time';
import { ADMIN_ROLES, ApiError, UserRole } from '@/types/api';

import { Label } from '@/components/label';
import { Iconify } from '@/components/iconify';
import { PageHeader } from '@/components/ui/PageHeader';
import { EmptyContent } from '@/components/empty-content';
import { LoadingScreen } from '@/components/loading-screen';

import { useOrder } from '@/features/orders/api';
import { useUser } from '@/features/users/api';
import { readBoolean, useExposedSettingMap } from '@/features/platform-settings/exposed';

import { SellerSupportAccessCard } from '@/features/support-access/SellerSupportAccessCard';
import { SupportEnterAccountCard } from '@/features/support-access/SupportEnterAccountCard';

import {
  resolveTicketAssigneeId,
  useClaimTicket,
  useOverrideTicket,
  usePostTicketMessage,
  useScheduleReversePickup,
  useTicket,
  useTicketAttachmentUploadUrl,
  useTicketAttachmentUrl,
} from './api';
import {
  ComposerFileList,
  MAX_ATTACHMENTS,
  requestFiles,
  screenFiles,
  uploadForMessage,
  type ComposerFile,
} from './TicketAttachmentUpload';
import {
  ClaimDialog,
  EscalateDialog,
  ForceRefundDialog,
  ResolveDialog,
} from './TicketActionDialogs';
import {
  CATEGORY_LABEL,
  LEVEL_COLOR,
  LEVEL_LABEL,
  STATUS_COLOR,
  STATUS_LABEL,
} from './status-badge';
import type {
  SupportMessageAttachment,
  SupportMessageAuthorRole,
  SupportMessageChannel,
  SupportTicket,
  SupportTicketMessage,
} from './types';

// ----------------------------------------------------------------------

const REFUND_ROLES = new Set<string>([
  UserRole.SUPER_ADMIN,
  UserRole.SUB_SUPER_ADMIN,
  UserRole.CLUSTER_ADMIN,
  UserRole.SUPPORT_ADMIN,
]);

/** How an SLA window is doing, as one label. */
const SlaPill = ({ dueAt, fulfilledAt }: { dueAt: string; fulfilledAt: string | null }) => {
  if (fulfilledAt) {
    return (
      <Label variant="soft" color="success">
        Met
      </Label>
    );
  }
  const ms = new Date(dueAt).getTime() - Date.now();
  if (ms < 0) {
    return (
      <Label variant="soft" color="error">
        Breached
      </Label>
    );
  }
  const hours = Math.round(ms / 3_600_000);
  return (
    <Label variant="soft" color={hours < 6 ? 'warning' : 'info'}>
      {hours}h left
    </Label>
  );
};

/**
 * A user id rendered as their name. Ids are meaningless to whoever is reading
 * the ticket, so the id itself is never shown — just a dash while it resolves
 * or if the account is gone.
 */
const UserName = ({ id }: { id: string | null | undefined }) => {
  const { data, isLoading } = useUser(id ?? undefined);
  if (!id) return <Box component="span" sx={{ color: 'text.disabled' }}>—</Box>;
  if (isLoading) return <Skeleton width={90} sx={{ display: 'inline-block' }} />;
  return <>{data?.name ?? '—'}</>;
};

/** One label/value line. */
const Row = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <Stack
    direction="row"
    spacing={2}
    sx={{ typography: 'body2', justifyContent: 'space-between', alignItems: 'baseline' }}
  >
    <Box component="span" sx={{ color: 'text.secondary', flexShrink: 0 }}>
      {label}
    </Box>
    <Box component="span" sx={{ textAlign: 'right', fontWeight: 'fontWeightMedium' }}>
      {value}
    </Box>
  </Stack>
);

// ----------------------------------------------------------------------

export const TicketDetailPage = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();

  const { data, isLoading, isError, error } = useTicket(id);
  const reversePickup = useScheduleReversePickup();
  const override = useOverrideTicket();

  const isSuperTier =
    user?.role === UserRole.SUPER_ADMIN || user?.role === UserRole.SUB_SUPER_ADMIN;

  const [tab, setTab] = useState<'conversation' | 'details' | 'attachments' | 'history'>(
    'conversation',
  );
  const [claimOpen, setClaimOpen] = useState(false);
  const [resolveOpen, setResolveOpen] = useState(false);
  const [escalateOpen, setEscalateOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);
  const [overrideOpen, setOverrideOpen] = useState(false);
  const [ovrStatus, setOvrStatus] = useState('OPEN');
  const [ovrReason, setOvrReason] = useState('');
  const [ovrErr, setOvrErr] = useState<string | null>(null);

  // This page is mounted under /admin, /seller and /promoter. Going "back" has
  // to stay inside the caller's own section — sending a seller to /admin/support
  // lands them on a 403.
  const section = location.pathname.startsWith('/seller')
    ? '/seller'
    : location.pathname.startsWith('/promoter')
      ? '/promoter'
      : '/admin';
  const ticketsPath = `${section}/support`;

  if (isLoading) return <LoadingScreen sx={{ py: 20 }} />;

  if (isError || !data) {
    return (
      <>
        <PageHeader title="Ticket" />
        <EmptyContent
          filled
          title="Ticket not found"
          description={error instanceof Error ? error.message : 'It may have been removed.'}
          action={
            <Button
              variant="contained"
              onClick={() => navigate(ticketsPath)}
              startIcon={<Iconify icon="eva:arrow-ios-back-fill" />}
              sx={{ mt: 3 }}
            >
              Back to tickets
            </Button>
          }
          sx={{ py: 10, mt: 3 }}
        />
      </>
    );
  }

  const ticket = data.ticket;
  const isStaff = user ? ADMIN_ROLES.has(user.role) : false;
  const effectiveAssigneeId = resolveTicketAssigneeId(ticket);
  const isAssignedToMe = Boolean(user && ticket.assignedTo === user.id);
  const isAssignedOrHandledByMe = Boolean(user && effectiveAssigneeId === user.id);
  const isActive = ticket.status !== 'RESOLVED' && ticket.status !== 'CLOSED';
  const canRefund = Boolean(user && REFUND_ROLES.has(user.role));
  const canSchedulePickup = isActive && Boolean(ticket.orderId);
  // Counted the way the gallery counts: the request's files plus every
  // message's. The flat `attachments` list leaves out internal notes' files,
  // which staff do see, so it was never the number on this tab.
  const attachmentCount =
    requestFiles(ticket).length +
    (ticket.messages ?? []).reduce((n, m) => n + (m.attachments?.length ?? 0), 0);

  const applyOverride = async () => {
    if (ovrReason.trim().length < 3) {
      setOvrErr('A reason is required.');
      return;
    }
    setOvrErr(null);
    try {
      await override.mutateAsync({
        id: ticket.id,
        status: ovrStatus,
        reason: ovrReason.trim(),
      });
      setOverrideOpen(false);
    } catch (err) {
      setOvrErr(err instanceof ApiError ? err.message : 'Override failed');
    }
  };

  return (
    <>
      <PageHeader
        title={ticket.ticketNumber}
        links={[
          { name: 'Dashboard', href: '/' },
          { name: 'Support', href: ticketsPath },
          { name: ticket.ticketNumber },
        ]}
        action={
          <Button
            variant="outlined"
            onClick={() => navigate(ticketsPath)}
            startIcon={<Iconify icon="eva:arrow-ios-back-fill" />}
          >
            Back to tickets
          </Button>
        }
      />

      {/* Hero — what the ticket is, how it is doing, and what can be done. */}
      <Card
        sx={{
          mt: 3,
          p: 3,
          backgroundImage: (theme) =>
            `linear-gradient(135deg, ${varAlpha(
              theme.vars.palette.primary.lighterChannel,
              0.48,
            )}, ${varAlpha(theme.vars.palette.primary.lightChannel, 0.32)})`,
        }}
      >
        <Stack spacing={2}>
          <Stack
            direction={{ xs: 'column', md: 'row' }}
            spacing={2}
            justifyContent="space-between"
            alignItems={{ xs: 'flex-start', md: 'flex-start' }}
          >
            <Stack spacing={1} sx={{ minWidth: 0 }}>
              <Typography variant="h4">{ticket.subject}</Typography>

              <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap alignItems="center">
                <Label variant="soft" color={STATUS_COLOR[ticket.status]}>
                  {STATUS_LABEL[ticket.status]}
                </Label>
                <Label variant="soft" color={LEVEL_COLOR[ticket.escalationLevel]}>
                  {LEVEL_LABEL[ticket.escalationLevel]}
                </Label>
                <Label variant="soft">{CATEGORY_LABEL[ticket.category] ?? ticket.category}</Label>
                {isAssignedOrHandledByMe ? (
                  <Label variant="soft" color="info">
                    Assigned to me
                  </Label>
                ) : (
                  effectiveAssigneeId && (
                    <Label variant="soft" color="info">
                      Assigned to <UserName id={effectiveAssigneeId} />
                    </Label>
                  )
                )}
                {data.sla.responseBreached && (
                  <Label variant="filled" color="error">
                    Response SLA breached
                  </Label>
                )}
                {data.sla.resolutionBreached && (
                  <Label variant="filled" color="error">
                    Resolution SLA breached
                  </Label>
                )}
              </Stack>

              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                Raised {fDateTime(ticket.createdAt)} by{' '}
                <Box component="span" sx={{ color: 'text.primary' }}>
                  <UserName id={ticket.raisedBy} />
                </Box>{' '}
                ({ticket.raiserRole.toLowerCase()})
              </Typography>
            </Stack>

            <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ flexShrink: 0 }}>
              {/* An unclaimed ticket is nobody's job until someone takes it. */}
              {isStaff && isActive && !ticket.assignedTo && (
                <Button
                  variant="contained"
                  onClick={() => setClaimOpen(true)}
                  startIcon={<Iconify icon="solar:hand-shake-bold" />}
                >
                  Claim
                </Button>
              )}

              {isActive && ticket.assignedTo && (
                <Button
                  variant="contained"
                  color="success"
                  onClick={() => setResolveOpen(true)}
                  startIcon={<Iconify icon="solar:check-circle-bold" />}
                >
                  Resolve
                </Button>
              )}

              {isStaff && isActive && ticket.escalationLevel !== 'super' && (
                <Button
                  variant="outlined"
                  color="warning"
                  onClick={() => setEscalateOpen(true)}
                  startIcon={<Iconify icon="solar:arrow-up-bold" />}
                >
                  Escalate
                </Button>
              )}

              {canRefund && ticket.orderId && (
                <Button
                  variant="outlined"
                  onClick={() => setRefundOpen(true)}
                  startIcon={<Iconify icon="solar:wallet-money-bold" />}
                >
                  Force refund
                </Button>
              )}

              {canSchedulePickup && (
                <LoadingButton
                  variant="outlined"
                  loading={reversePickup.isPending}
                  onClick={() => reversePickup.mutate({ id: ticket.id })}
                  startIcon={<Iconify icon="solar:delivery-bold" />}
                >
                  Reverse pickup
                </LoadingButton>
              )}

              {isSuperTier && (
                <Button
                  variant="outlined"
                  color="error"
                  onClick={() => {
                    setOvrStatus(ticket.status);
                    setOvrReason('');
                    setOvrErr(null);
                    setOverrideOpen(true);
                  }}
                  startIcon={<Iconify icon="solar:lock-password-bold" />}
                >
                  Override
                </Button>
              )}
            </Stack>
          </Stack>
        </Stack>
      </Card>

      {/* Tabs rather than one long scroll — a ticket has four separate things
          to look at, and only one of them is wanted at a time. */}
      <Card sx={{ mt: 3 }}>
        <Tabs
          value={tab}
          onChange={(_e, v) => setTab(v)}
          sx={{
            px: 3,
            boxShadow: (theme) =>
              `inset 0 -2px 0 0 ${varAlpha(theme.vars.palette.grey['500Channel'], 0.08)}`,
          }}
        >
          <Tab
            value="conversation"
            label={`Conversation (${ticket.messages?.length ?? 0})`}
          />
          <Tab value="details" label="Details" />
          <Tab value="attachments" label={`Attachments (${attachmentCount})`} />
          <Tab value="history" label={`History (${ticket.history.length})`} />
        </Tabs>

        {tab === 'conversation' && (
          <Grid container spacing={3} sx={{ p: 3 }}>
            <Grid xs={12} lg={8}>
              <ConversationCard ticket={ticket} active={isActive} isStaff={isStaff} />
            </Grid>

            <Grid xs={12} lg={4}>
              <Stack spacing={3}>
                {/* Only on a product-support ticket, and only for the two
                    people it concerns: the seller who raised it and the admin
                    it is assigned to. */}
                {ticket.category === 'product_support' && !isStaff && (
                  <SellerSupportAccessCard ticketId={ticket.id} ticketOpen={isActive} />
                )}
                {ticket.category === 'product_support' &&
                  isStaff &&
                  isAssignedToMe &&
                  isActive && <SupportEnterAccountCard ticketId={ticket.id} />}

                <SlaCard ticket={ticket} />
                <OrderContextCard
                  orderId={ticket.orderId}
                  raisedBy={ticket.raisedBy}
                  section={section}
                />
              </Stack>
            </Grid>
          </Grid>
        )}

        {tab === 'details' && (
          <Grid container spacing={3} sx={{ p: 3 }}>
            <Grid xs={12} md={7}>
              <Stack spacing={3}>
                <Box>
                  <CardHeader title="Description" sx={{ p: 0, mb: 2 }} />
                  <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>
                    {ticket.description}
                  </Typography>
                </Box>

                <Divider sx={{ borderStyle: 'dashed' }} />

                <Box>
                  <CardHeader title="Resolution" sx={{ p: 0, mb: 2 }} />
                  <Stack spacing={1.5}>
                    <Row label="Action" value={ticket.resolution.action ?? '—'} />
                    <Row label="By" value={<UserName id={ticket.resolution.by} />} />
                    <Row
                      label="At"
                      value={ticket.resolution.at ? fDateTime(ticket.resolution.at) : '—'}
                    />

                    {ticket.resolution.notes && (
                      <Box>
                        <Typography variant="caption" sx={{ color: 'text.disabled' }}>
                          Notes
                        </Typography>
                        <Typography variant="body2" sx={{ mt: 0.5, whiteSpace: 'pre-wrap' }}>
                          {ticket.resolution.notes}
                        </Typography>
                      </Box>
                    )}

                    {ticket.refundIssued && (
                      <Alert severity="success" sx={{ typography: 'caption' }}>
                        Refund of {formatInr(ticket.refundIssued.amountInr)} issued{' '}
                        {fDateTime(ticket.refundIssued.at)} by{' '}
                        <UserName id={ticket.refundIssued.by} />
                      </Alert>
                    )}
                  </Stack>
                </Box>
              </Stack>
            </Grid>

            <Grid xs={12} md={5}>
              <Stack spacing={3}>
                <SlaCard ticket={ticket} />
                <OrderContextCard
                  orderId={ticket.orderId}
                  raisedBy={ticket.raisedBy}
                  section={section}
                />
              </Stack>
            </Grid>
          </Grid>
        )}

        {tab === 'attachments' && <AttachmentsTab ticket={ticket} />}

        {tab === 'history' && (
          <>
            {ticket.history.length === 0 ? (
              <CardContent>
                <EmptyContent
                  filled
                  title="Nothing recorded yet"
                  description="Actions on this ticket will appear here."
                  sx={{ py: 8 }}
                />
              </CardContent>
            ) : (
              <Timeline
                sx={{
                  m: 0,
                  p: 3,
                  [`& .${timelineItemClasses.root}:before`]: { flex: 0, padding: 0 },
                }}
              >
                {ticket.history.map((event, i) => (
                  <TimelineItem key={i}>
                    <TimelineSeparator>
                      <TimelineDot
                        color={
                          /escalat/i.test(event.event)
                            ? 'warning'
                            : /resolv|close/i.test(event.event)
                              ? 'success'
                              : /overrid|reject/i.test(event.event)
                                ? 'error'
                                : 'primary'
                        }
                      />
                      {i !== ticket.history.length - 1 && <TimelineConnector />}
                    </TimelineSeparator>

                    <TimelineContent>
                      <Stack
                        direction="row"
                        spacing={1}
                        alignItems="center"
                        flexWrap="wrap"
                        useFlexGap
                      >
                        <Typography variant="subtitle2">{event.event}</Typography>
                        {event.fromStatus && event.toStatus && (
                          <Typography variant="caption" sx={{ color: 'text.disabled' }}>
                            {event.fromStatus} → {event.toStatus}
                          </Typography>
                        )}
                        {event.fromLevel && event.toLevel && (
                          <Typography variant="caption" sx={{ color: 'text.disabled' }}>
                            {event.fromLevel} → {event.toLevel}
                          </Typography>
                        )}
                      </Stack>

                      <Typography variant="caption" sx={{ color: 'text.disabled' }}>
                        {fDateTime(event.at)}
                        {event.byUserId && (
                          <>
                            {' · '}
                            <UserName id={event.byUserId} />
                          </>
                        )}
                      </Typography>

                      {event.notes && (
                        <Typography variant="body2" sx={{ mt: 0.5, whiteSpace: 'pre-wrap' }}>
                          {event.notes}
                        </Typography>
                      )}
                    </TimelineContent>
                  </TimelineItem>
                ))}
              </Timeline>
            )}
          </>
        )}
      </Card>

      {/* Override — super tier only, and always with a reason on record. */}
      <Dialog open={overrideOpen} onClose={() => setOverrideOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>Override ticket decision</DialogTitle>

        <DialogContent>
          <Stack spacing={2.5}>
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>
              Force a new status with a mandatory reason. The previous handler and the customer
              are notified, and the change is logged.
            </Typography>

            <TextField
              select
              fullWidth
              label="New status"
              value={ovrStatus}
              onChange={(e) => setOvrStatus(e.target.value)}
              InputLabelProps={{ shrink: true }}
            >
              <MenuItem value="OPEN">Open (reopen)</MenuItem>
              <MenuItem value="IN_PROGRESS">In progress</MenuItem>
              <MenuItem value="ESCALATED">Escalated</MenuItem>
              <MenuItem value="RESOLVED">Resolved</MenuItem>
              <MenuItem value="CLOSED">Closed</MenuItem>
            </TextField>

            <TextField
              fullWidth
              multiline
              minRows={3}
              required
              label="Reason"
              value={ovrReason}
              onChange={(e) => setOvrReason(e.target.value)}
              placeholder="Why is this decision being overridden?"
              InputLabelProps={{ shrink: true }}
            />

            {ovrErr && <Alert severity="error">{ovrErr}</Alert>}
          </Stack>
        </DialogContent>

        <DialogActions>
          <Button
            variant="outlined"
            onClick={() => setOverrideOpen(false)}
            disabled={override.isPending}
          >
            Cancel
          </Button>
          <LoadingButton
            variant="contained"
            color="error"
            loading={override.isPending}
            onClick={applyOverride}
          >
            Apply override
          </LoadingButton>
        </DialogActions>
      </Dialog>

      <ClaimDialog open={claimOpen} ticketId={ticket.id} onClose={() => setClaimOpen(false)} />
      <ResolveDialog open={resolveOpen} ticketId={ticket.id} onClose={() => setResolveOpen(false)} />
      <EscalateDialog
        open={escalateOpen}
        ticketId={ticket.id}
        onClose={() => setEscalateOpen(false)}
      />
      <ForceRefundDialog open={refundOpen} ticketId={ticket.id} onClose={() => setRefundOpen(false)} />
    </>
  );
};

// ----------------------------------------------------------------------

/** Both SLA windows, each with how it is doing and when it is due. */
const SlaCard = ({ ticket }: { ticket: SupportTicket }) => (
  <Card>
    <CardHeader title="SLA" subheader="Windows come from platform settings." />
    <CardContent>
      <Stack spacing={2}>
        <Stack spacing={0.5}>
          <Row
            label="First response"
            value={
              <SlaPill
                dueAt={ticket.sla.responseDueAt}
                fulfilledAt={ticket.sla.firstResponseAt}
              />
            }
          />
          <Typography variant="caption" sx={{ color: 'text.disabled' }}>
            due {fDateTime(ticket.sla.responseDueAt)}
          </Typography>
        </Stack>

        <Stack spacing={0.5}>
          <Row
            label="Resolution"
            value={
              <SlaPill dueAt={ticket.sla.resolutionDueAt} fulfilledAt={ticket.sla.resolvedAt} />
            }
          />
          <Typography variant="caption" sx={{ color: 'text.disabled' }}>
            due {fDateTime(ticket.sla.resolutionDueAt)}
          </Typography>
        </Stack>

        {ticket.sla.firstResponseAt === null && (
          <Alert severity="warning" sx={{ typography: 'caption' }}>
            No first response yet — posting a customer reply stamps it.
          </Alert>
        )}
      </Stack>
    </CardContent>
  </Card>
);

const ConversationCard = ({
  ticket,
  active,
  isStaff,
}: {
  ticket: SupportTicket;
  active: boolean;
  isStaff: boolean;
}) => {
  // The exposed-settings endpoint is admin-only — skip it for raiser views.
  const { map: settings } = useExposedSettingMap(isStaff);
  const internalAllowed = isStaff && readBoolean(settings, 'support.allowInternalNotes', true);
  const post = usePostTicketMessage();
  const claim = useClaimTicket();

  const presign = useTicketAttachmentUploadUrl();
  const fileInput = useRef<HTMLInputElement>(null);

  const [body, setBody] = useState('');
  const [files, setFiles] = useState<ComposerFile[]>([]);
  const [internal, setInternal] = useState(false);
  const [channel, setChannel] = useState<SupportMessageChannel>('in_app');
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const messages = useMemo(
    () =>
      [...(ticket.messages ?? [])].sort(
        (a, b) => new Date(a.at).getTime() - new Date(b.at).getTime(),
      ),
    [ticket.messages],
  );

  const isInternal = internalAllowed && internal;
  // Internal notes never email the customer — force the in-app channel.
  const effectiveChannel: SupportMessageChannel = isInternal ? 'in_app' : channel;

  const storedCount = ticket.attachments.length;
  const slotsFull = storedCount + files.length >= MAX_ATTACHMENTS;
  const nothingToSend = !body.trim() && files.length === 0;

  const onPickFiles = (e: ChangeEvent<HTMLInputElement>) => {
    const { accepted, problem } = screenFiles(e.target.files, storedCount + files.length);
    e.target.value = '';
    setNote(problem);
    if (accepted.length) setFiles((prev) => [...prev, ...accepted]);
  };

  /**
   * Text and files in one request.
   *
   * The files go to S3 first and their keys ride along with the message, so a
   * reply and its photos arrive together rather than the photos landing in a
   * shared pile. A file that fails stays in the box with the reason: pressing
   * Send again retries it and leaves the ones that went up alone.
   */
  const submit = async () => {
    if (nothingToSend || sending) return;
    setError(null);
    setNote(null);
    setSending(true);

    try {
      let uploaded: Awaited<ReturnType<typeof uploadForMessage>> = {
        attachments: [],
        failed: [],
      };

      if (files.length > 0) {
        setFiles((prev) => prev.map((f) => ({ ...f, progress: 0, failed: false })));
        uploaded = await uploadForMessage(
          ticket.id,
          files,
          presign.mutateAsync,
          (fileId, fraction) =>
            setFiles((prev) =>
              prev.map((f) => (f.id === fileId ? { ...f, progress: fraction } : f)),
            ),
        );

        if (uploaded.failed.length > 0) {
          // Keep only what failed, so Send is a retry of exactly those.
          setFiles((prev) =>
            prev
              .filter((f) => uploaded.failed.includes(f.id))
              .map((f) => ({ ...f, failed: true, progress: undefined })),
          );
          if (uploaded.attachments.length === 0 && !body.trim()) {
            setError('Nothing uploaded. Check the connection and try again.');
            return;
          }
        }
      }

      await post.mutateAsync({
        id: ticket.id,
        body: body.trim(),
        internal: isInternal,
        channel: effectiveChannel,
        attachments: uploaded.attachments,
      });

      // Replying to an unclaimed ticket means the responder is handling it —
      // auto-claim it on the backend so the queue reflects the assignment.
      if (isStaff && !ticket.assignedTo && !isInternal) {
        try {
          await claim.mutateAsync({ id: ticket.id });
        } catch {
          // Reply already succeeded; ignore if claiming is restricted at this tier/status.
        }
      }

      setBody('');
      setInternal(false);
      setChannel('in_app');
      if (uploaded.failed.length === 0) setFiles([]);
      else
        setNote(
          `Sent. ${uploaded.failed.length} file${uploaded.failed.length > 1 ? 's' : ''} did not upload — press Send again to retry.`,
        );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to post message');
    } finally {
      setSending(false);
    }
  };

  const sendIcon =
    effectiveChannel === 'email'
      ? 'solar:letter-bold'
      : effectiveChannel === 'call'
        ? 'solar:phone-bold'
        : 'solar:plain-bold';

  const sendLabel = isInternal
    ? 'Post internal note'
    : effectiveChannel === 'email'
      ? 'Send as email'
      : effectiveChannel === 'call'
        ? 'Log call'
        : 'Send reply';

  return (
    <Card>
      <CardHeader
        title="Conversation"
        subheader="Customer replies are visible to the raiser. Internal notes stay staff-only."
      />

      <CardContent>
        <Stack spacing={2}>
          {/* The original request opens the thread. Reading the complaint and
              the replies as one conversation is the whole point; it used to
              live on another tab. */}
          <Stack spacing={2}>
            <RequestBubble ticket={ticket} />
            {messages.map((m, i) => (
              <MessageBubble key={m._id ?? i} ticketId={ticket.id} message={m} />
            ))}
          </Stack>

          {messages.length === 0 && (
            <Typography variant="body2" sx={{ color: 'text.disabled' }}>
              No replies yet. Post one to start the thread.
            </Typography>
          )}

          <Divider sx={{ borderStyle: 'dashed' }} />

          {active ? (
            <Stack spacing={2}>
              <TextField
                fullWidth
                multiline
                minRows={3}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder={
                  isInternal
                    ? 'Internal note — visible to staff only…'
                    : effectiveChannel === 'email'
                      ? 'Reply — also emailed to the customer…'
                      : effectiveChannel === 'call'
                        ? 'Call-log note — what was discussed on the call…'
                        : 'Reply to the customer…'
                }
                // A tinted box is a standing reminder that this one is not
                // going to the customer.
                sx={
                  isInternal
                    ? {
                        '& .MuiInputBase-root': {
                          bgcolor: (theme) => alpha(theme.palette.warning.main, 0.08),
                        },
                      }
                    : undefined
                }
              />

              <ComposerFileList
                files={files}
                disabled={sending}
                onRemove={(fileId) => setFiles((prev) => prev.filter((f) => f.id !== fileId))}
              />

              {isInternal && files.length > 0 && (
                <Alert severity="warning" sx={{ typography: 'caption' }}>
                  These files go on an internal note — the customer will not see
                  them or be able to open them.
                </Alert>
              )}

              <Stack
                direction="row"
                spacing={2}
                alignItems="center"
                flexWrap="wrap"
                useFlexGap
              >
                {internalAllowed && (
                  <FormControlLabel
                    control={
                      <Checkbox
                        checked={internal}
                        onChange={(e) => setInternal(e.target.checked)}
                      />
                    }
                    label={
                      <Stack direction="row" spacing={0.5} alignItems="center">
                        <Iconify icon="solar:lock-password-bold" width={16} />
                        <Box component="span" sx={{ typography: 'body2' }}>
                          Internal note (staff-only)
                        </Box>
                      </Stack>
                    }
                  />
                )}

                {!isInternal && (
                  <TextField
                    select
                    size="small"
                    label="Channel"
                    value={channel}
                    onChange={(e) => setChannel(e.target.value as SupportMessageChannel)}
                    sx={{ width: 180 }}
                    InputLabelProps={{ shrink: true }}
                  >
                    <MenuItem value="in_app">In-app reply</MenuItem>
                    <MenuItem value="email">Send as email</MenuItem>
                    <MenuItem value="call">Log a call</MenuItem>
                  </TextField>
                )}

                <Tooltip
                  arrow
                  placement="top"
                  title={
                    slotsFull
                      ? `All ${MAX_ATTACHMENTS} attachment slots used`
                      : 'Attach a photo or PDF to this reply'
                  }
                >
                  <Button
                    color="inherit"
                    variant="outlined"
                    disabled={sending || slotsFull}
                    onClick={() => fileInput.current?.click()}
                    startIcon={<Iconify icon="solar:paperclip-bold" />}
                  >
                    Attach
                  </Button>
                </Tooltip>

                <Box sx={{ typography: 'caption', color: 'text.disabled' }}>
                  {storedCount + files.length} of {MAX_ATTACHMENTS}
                </Box>

                <LoadingButton
                  variant="contained"
                  loading={sending || post.isPending || claim.isPending}
                  disabled={nothingToSend}
                  onClick={submit}
                  startIcon={<Iconify icon={sendIcon} />}
                  sx={{ ml: 'auto' }}
                >
                  {sendLabel}
                </LoadingButton>
              </Stack>

              <input
                ref={fileInput}
                type="file"
                hidden
                multiple
                accept="image/*,application/pdf"
                onChange={onPickFiles}
                disabled={sending || slotsFull}
              />

              {note && (
                <Alert severity="warning" onClose={() => setNote(null)}>
                  {note}
                </Alert>
              )}
              {error && <Alert severity="error">{error}</Alert>}
            </Stack>
          ) : (
            <Typography variant="body2" sx={{ color: 'text.disabled' }}>
              This ticket is {ticket.status.toLowerCase()} — the thread is closed to new messages.
            </Typography>
          )}
        </Stack>
      </CardContent>
    </Card>
  );
};

// ----------------------------------------------------------------------

/** What to call whoever wrote a message. */
const ROLE_LABEL: Record<SupportMessageAuthorRole, string> = {
  STAFF: 'Support',
  SELLER: 'Seller',
  PROMOTER: 'Promoter',
  BUYER: 'Buyer',
};

/**
 * The ticket's original request, read as the first message in the thread.
 *
 * It is not a message in the database — it is the ticket's own description and
 * the files raised with it — but it is the first thing the customer said, and
 * reading it anywhere other than the top of the conversation means scrolling
 * between two tabs to follow one complaint.
 */
const RequestBubble = ({ ticket }: { ticket: SupportTicket }) => {
  const files = useMemo(
    () =>
      requestFiles(ticket).filter((f) => {
        const match = KEY_USER_TS_RE.exec(f.s3Key);
        return !match || match[1] === ticket.raisedBy;
      }),
    [ticket],
  );

  return (
    <Card variant="outlined" sx={{ p: 2, bgcolor: 'background.neutral' }}>
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
        <Label variant="soft">{ROLE_LABEL[ticket.raiserRole] ?? 'Customer'}</Label>
        <Typography variant="subtitle2">
          <UserName id={ticket.raisedBy} />
        </Typography>
        <Typography variant="caption" sx={{ color: 'text.disabled' }}>
          · raised the ticket
        </Typography>
        <Typography variant="caption" sx={{ color: 'text.disabled', ml: 'auto' }}>
          {fDateTime(ticket.createdAt)}
        </Typography>
      </Stack>

      <Typography variant="body2" sx={{ mt: 1, whiteSpace: 'pre-wrap' }}>
        {ticket.description}
      </Typography>

      <MessageFiles ticketId={ticket.id} files={files} />
    </Card>
  );
};

const MessageBubble = ({
  ticketId,
  message,
}: {
  ticketId: string;
  message: SupportTicketMessage;
}) => {
  const isStaff = message.authorRole === 'STAFF';

  const authorLabel = ROLE_LABEL[message.authorRole] ?? 'Customer';

  return (
    <Card
      variant="outlined"
      sx={{
        p: 2,
        ...(message.internal
          ? {
              borderColor: (theme) => alpha(theme.palette.warning.main, 0.32),
              bgcolor: (theme) => alpha(theme.palette.warning.main, 0.08),
            }
          : isStaff
            ? { bgcolor: (theme) => alpha(theme.palette.info.main, 0.06) }
            : { bgcolor: 'background.neutral' }),
      }}
    >
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
        {message.internal ? (
          <Label
            variant="soft"
            color="warning"
            startIcon={<Iconify icon="solar:lock-password-bold" />}
          >
            Internal note
          </Label>
        ) : (
          <Label variant="soft" color={isStaff ? 'info' : 'default'}>
            {authorLabel}
          </Label>
        )}

        {/* Who, by name. "Support said" is not enough when four people share
            a queue and somebody has to be asked about a decision. */}
        <Typography variant="subtitle2">
          <UserName id={message.authorId} />
        </Typography>

        {message.channel === 'email' && (
          <Label variant="soft" startIcon={<Iconify icon="solar:letter-bold" />}>
            Email
          </Label>
        )}
        {message.channel === 'call' && (
          <Label variant="soft" startIcon={<Iconify icon="solar:phone-bold" />}>
            Call
          </Label>
        )}

        <Typography variant="caption" sx={{ color: 'text.disabled', ml: 'auto' }}>
          {fDateTime(message.at)}
        </Typography>
      </Stack>

      {message.body && (
        <Typography variant="body2" sx={{ mt: 1, whiteSpace: 'pre-wrap' }}>
          {message.body}
        </Typography>
      )}

      <MessageFiles ticketId={ticketId} files={message.attachments ?? []} />
    </Card>
  );
};

// ----------------------------------------------------------------------

const isImageFile = (nameOrKey: string) => /\.(jpe?g|png|webp|gif|heic|heif)$/i.test(nameOrKey);

/** One image on a message, previewed where it was sent. */
const InlineImage = ({
  ticketId,
  file,
}: {
  ticketId: string;
  file: SupportMessageAttachment;
}) => {
  const { data, isLoading, isError } = useTicketAttachmentUrl(ticketId, file.s3Key);

  if (isLoading) return <Skeleton variant="rounded" width={96} height={96} />;
  if (isError || !data?.url) return <InlineFile ticketId={ticketId} file={file} />;

  return (
    <Tooltip title={file.fileName} arrow placement="top">
      <Box
        component="a"
        href={data.url}
        target="_blank"
        rel="noreferrer"
        sx={{
          width: 96,
          height: 96,
          borderRadius: 1,
          overflow: 'hidden',
          display: 'block',
          bgcolor: 'background.neutral',
        }}
      >
        <Box
          component="img"
          src={data.url}
          alt={file.fileName}
          sx={{ width: 1, height: 1, objectFit: 'cover' }}
        />
      </Box>
    </Tooltip>
  );
};

/** A PDF or anything else: the sender's own name for it, view or download. */
const InlineFile = ({
  ticketId,
  file,
}: {
  ticketId: string;
  file: SupportMessageAttachment;
}) => {
  const { data, isLoading } = useTicketAttachmentUrl(ticketId, file.s3Key);

  return (
    <Stack
      direction="row"
      spacing={1}
      alignItems="center"
      sx={{ px: 1.25, py: 0.75, borderRadius: 1, bgcolor: 'background.paper' }}
    >
      <Iconify
        width={20}
        icon="solar:file-text-bold"
        sx={{ flexShrink: 0, color: 'text.secondary' }}
      />
      <Box
        sx={{
          minWidth: 0,
          flexGrow: 1,
          typography: 'body2',
          overflow: 'hidden',
          whiteSpace: 'nowrap',
          textOverflow: 'ellipsis',
        }}
      >
        {file.fileName}
      </Box>
      {isLoading ? (
        <Skeleton width={72} sx={{ flexShrink: 0 }} />
      ) : (
        data?.url && (
          <Stack direction="row" spacing={0.5} sx={{ flexShrink: 0 }}>
            <Button size="small" color="inherit" href={data.url} target="_blank" rel="noreferrer">
              View
            </Button>
            <Button size="small" color="inherit" href={data.url} download={file.fileName}>
              Save
            </Button>
          </Stack>
        )
      )}
    </Stack>
  );
};

/**
 * The files on one message, inside it.
 *
 * Images preview; a PDF gets its name with both a view and a download link,
 * because "read it now" and "keep a copy" are different needs and the second
 * one used to mean right-click.
 */
const MessageFiles = ({
  ticketId,
  files,
}: {
  ticketId: string;
  files: SupportMessageAttachment[];
}) => {
  if (files.length === 0) return null;

  const images = files.filter((f) => isImageFile(f.fileName || f.s3Key));
  const others = files.filter((f) => !isImageFile(f.fileName || f.s3Key));

  return (
    <Stack spacing={1} sx={{ mt: 1.5 }}>
      {images.length > 0 && (
        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
          {images.map((f) => (
            <InlineImage key={f.s3Key} ticketId={ticketId} file={f} />
          ))}
        </Stack>
      )}
      {others.map((f) => (
        <InlineFile key={f.s3Key} ticketId={ticketId} file={f} />
      ))}
    </Stack>
  );
};

// ----------------------------------------------------------------------

/**
 * Every file on the ticket, with where it came from.
 *
 * The gallery's job is to answer "who sent this, and what were they saying at
 * the time" — so each file is paired with its sender and the message it rode
 * in on. The flat `attachments` list on the ticket cannot answer that, and it
 * deliberately excludes internal notes' files; this walks the thread instead,
 * which is also the only way staff see what is stapled to a note.
 */
interface GalleryItem {
  file: SupportMessageAttachment;
  authorId: string | null;
  authorRole: SupportMessageAuthorRole;
  origin: 'customer' | 'admin';
  at: string;
  internal: boolean;
  /** 1-based position in the thread; absent for the original request or standalone uploads. */
  reply?: number;
  excerpt: string;
}

/** Matches `<userId>-<epochMs>-<rand>` keys generated by `/support/tickets/:id/attachment-upload-url`. */
const KEY_USER_TS_RE = /(?:^|\/)([0-9a-f]{20,28})-(\d{12,13})-/i;

const excerptOf = (text: string): string =>
  text.length > 90 ? `${text.slice(0, 90).trimEnd()}…` : text;

const classifyLegacyAttachment = (
  ticket: SupportTicket,
  file: SupportMessageAttachment,
): GalleryItem => {
  const match = KEY_USER_TS_RE.exec(file.s3Key);
  if (match) {
    const uploaderId = match[1];
    const ts = Number(match[2]);
    const at = Number.isFinite(ts) && ts > 0 ? new Date(ts).toISOString() : ticket.createdAt;
    if (uploaderId !== ticket.raisedBy) {
      return {
        file,
        authorId: uploaderId,
        authorRole: 'STAFF',
        origin: 'admin',
        at,
        internal: false,
        excerpt: 'Sent by support team',
      };
    }
    return {
      file,
      authorId: uploaderId,
      authorRole: ticket.raiserRole as SupportMessageAuthorRole,
      origin: 'customer',
      at,
      internal: false,
      excerpt: excerptOf(ticket.description),
    };
  }

  return {
    file,
    authorId: ticket.raisedBy,
    authorRole: ticket.raiserRole as SupportMessageAuthorRole,
    origin: 'customer',
    at: ticket.createdAt,
    internal: false,
    excerpt: excerptOf(ticket.description),
  };
};

const buildGallery = (ticket: SupportTicket): GalleryItem[] => {
  const items: GalleryItem[] = requestFiles(ticket).map((file) =>
    classifyLegacyAttachment(ticket, file),
  );

  const thread = [...(ticket.messages ?? [])].sort(
    (a, b) => new Date(a.at).getTime() - new Date(b.at).getTime(),
  );

  thread.forEach((m, i) => {
    for (const file of m.attachments ?? []) {
      items.push({
        file,
        authorId: m.authorId,
        authorRole: m.authorRole,
        origin: m.authorRole === 'STAFF' ? 'admin' : 'customer',
        at: m.at,
        internal: m.internal,
        reply: i + 1,
        excerpt: m.body ? excerptOf(m.body) : 'Sent without a note',
      });
    }
  });

  return items;
};

const ATTACHMENT_GRID_SX = {
  display: 'grid',
  gap: 2,
  gridTemplateColumns: {
    xs: '1fr',
    sm: 'repeat(2, minmax(0, 1fr))',
    md: 'repeat(3, minmax(0, 1fr))',
    lg: 'repeat(4, minmax(0, 1fr))',
  },
} as const;

/**
 * One attachment, fetched through a signed URL. The stored value is an S3 key
 * in a private bucket, so it is never shown — the file name is what a person
 * recognises, and images preview inline.
 */
const AttachmentCard = ({ ticketId, item }: { ticketId: string; item: GalleryItem }) => {
  const { file } = item;
  const { data, isLoading, isError } = useTicketAttachmentUrl(ticketId, file.s3Key);

  const url = data?.url;
  const image = isImageFile(file.fileName || file.s3Key);
  const isAdminOrigin = item.origin === 'admin';
  const roleLabel = ROLE_LABEL[item.authorRole] ?? 'Customer';

  return (
    <Card
      variant="outlined"
      sx={{
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        borderColor: (theme) =>
          alpha(
            item.internal
              ? theme.palette.warning.main
              : isAdminOrigin
                ? theme.palette.info.main
                : theme.palette.success.main,
            0.32,
          ),
      }}
    >
      <Box
        component="a"
        href={url}
        target="_blank"
        rel="noreferrer"
        onClick={(e: React.MouseEvent) => {
          if (!url) e.preventDefault();
        }}
        sx={{
          height: 132,
          position: 'relative',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          bgcolor: 'background.neutral',
          color: 'text.disabled',
          textDecoration: 'none',
        }}
      >
        {isLoading ? (
          <Skeleton variant="rectangular" width="100%" height="100%" />
        ) : isError ? (
          <Typography variant="caption">Preview unavailable</Typography>
        ) : image && url ? (
          <Box
            component="img"
            src={url}
            alt={file.fileName}
            sx={{ width: 1, height: 1, objectFit: 'cover' }}
          />
        ) : (
          <Iconify icon="solar:document-text-bold" width={36} />
        )}
      </Box>

      <Stack spacing={0.75} sx={{ px: 2, py: 1.5, flexGrow: 1 }}>
        <Stack direction="row" spacing={0.75} alignItems="center" flexWrap="wrap" useFlexGap>
          <Label
            variant="soft"
            color={isAdminOrigin ? 'info' : 'success'}
            startIcon={
              <Iconify
                icon={isAdminOrigin ? 'solar:headphones-round-bold' : 'solar:user-bold'}
                width={13}
              />
            }
          >
            {isAdminOrigin ? 'Sent by Admin' : `From Customer (${roleLabel})`}
          </Label>

          {item.internal && (
            <Label variant="soft" color="warning" sx={{ flexShrink: 0 }}>
              Internal
            </Label>
          )}
        </Stack>

        <Tooltip title={file.fileName} arrow placement="top">
          <Typography variant="subtitle2" noWrap sx={{ minWidth: 0 }}>
            {file.fileName}
          </Typography>
        </Tooltip>

        {/* Who sent it, and what they were saying when they did. A gallery of
            anonymous thumbnails cannot be acted on. */}
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>
          <UserName id={item.authorId} /> · {fDateTime(item.at)}
        </Typography>

        <Typography variant="caption" sx={{ color: 'text.disabled' }}>
          {item.reply ? `Reply ${item.reply}` : isAdminOrigin ? 'Admin upload' : 'Original request'}{' '}
          — “{item.excerpt}”
        </Typography>

        <Stack direction="row" spacing={0.5} sx={{ mt: 'auto', pt: 0.5 }}>
          {url && (
            <>
              <Button
                size="small"
                color="inherit"
                href={url}
                target="_blank"
                rel="noreferrer"
                endIcon={<Iconify icon="eva:external-link-fill" width={14} sx={{ ml: -0.5 }} />}
              >
                Open
              </Button>
              <Button size="small" color="inherit" href={url} download={file.fileName}>
                Save
              </Button>
            </>
          )}
        </Stack>
      </Stack>
    </Card>
  );
};

/**
 * Every file on the ticket in one place, grouped clearly into customer uploads
 * and admin-sent attachments so staff and customers never confuse them.
 */
const AttachmentsTab = ({ ticket }: { ticket: SupportTicket }) => {
  const items = useMemo(() => buildGallery(ticket), [ticket]);
  const customerItems = useMemo(() => items.filter((it) => it.origin === 'customer'), [items]);
  const adminItems = useMemo(() => items.filter((it) => it.origin === 'admin'), [items]);
  const customerRoleLabel = ROLE_LABEL[ticket.raiserRole] ?? 'Customer';

  return (
    <CardContent>
      {items.length === 0 ? (
        <EmptyContent
          filled
          title="No attachments"
          description="Nothing has been sent on this ticket yet. Attach a file to a reply in the Conversation tab."
          sx={{ py: 6 }}
        />
      ) : (
        <Stack spacing={3}>
          <Typography variant="caption" sx={{ color: 'text.disabled' }}>
            {items.length} file{items.length === 1 ? '' : 's'} total ({customerItems.length} from
            customer, {adminItems.length} sent by admin) · attach new ones to a reply in the
            Conversation tab
          </Typography>

          <Stack spacing={1.5}>
            <Stack direction="row" spacing={1} alignItems="center">
              <Iconify
                icon="solar:user-bold"
                width={18}
                sx={{ color: 'success.main', flexShrink: 0 }}
              />
              <Typography variant="subtitle2">From Customer ({customerRoleLabel})</Typography>
              <Label variant="soft" color="success">
                {customerItems.length}
              </Label>
            </Stack>

            {customerItems.length === 0 ? (
              <Typography variant="body2" sx={{ color: 'text.disabled', pl: 0.5 }}>
                No attachments uploaded by the customer.
              </Typography>
            ) : (
              <Box sx={ATTACHMENT_GRID_SX}>
                {customerItems.map((item, i) => (
                  <AttachmentCard
                    key={`customer-${item.file.s3Key}-${i}`}
                    ticketId={ticket.id}
                    item={item}
                  />
                ))}
              </Box>
            )}
          </Stack>

          <Divider sx={{ borderStyle: 'dashed' }} />

          <Stack spacing={1.5}>
            <Stack direction="row" spacing={1} alignItems="center">
              <Iconify
                icon="solar:headphones-round-bold"
                width={18}
                sx={{ color: 'info.main', flexShrink: 0 }}
              />
              <Typography variant="subtitle2">Sent by Admin</Typography>
              <Label variant="soft" color="info">
                {adminItems.length}
              </Label>
            </Stack>

            {adminItems.length === 0 ? (
              <Typography variant="body2" sx={{ color: 'text.disabled', pl: 0.5 }}>
                No attachments sent by admin yet.
              </Typography>
            ) : (
              <Box sx={ATTACHMENT_GRID_SX}>
                {adminItems.map((item, i) => (
                  <AttachmentCard
                    key={`admin-${item.file.s3Key}-${i}`}
                    ticketId={ticket.id}
                    item={item}
                  />
                ))}
              </Box>
            )}
          </Stack>
        </Stack>
      )}
    </CardContent>
  );
};

const OrderContextCard = ({
  orderId,
  raisedBy,
  section,
}: {
  orderId: string | null;
  raisedBy: string;
  section: string;
}) => {
  const navigate = useNavigate();
  const order = useOrder(orderId ?? undefined);
  const buyer = useUser(order.data?.buyerId);

  if (!orderId) {
    return (
      <Card>
        <CardHeader title="Context" />
        <CardContent>
          <Stack spacing={1.5}>
            <Row label="Raiser" value={<UserName id={raisedBy} />} />
            <Typography variant="body2" sx={{ color: 'text.disabled' }}>
              No order linked to this ticket.
            </Typography>
          </Stack>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader
        title="Linked order"
        subheader="Context for resolving this ticket."
        action={
          <Button
            size="small"
            color="inherit"
            onClick={() => navigate(`${section}/orders/${orderId}`)}
            endIcon={<Iconify icon="eva:arrow-ios-forward-fill" width={16} sx={{ ml: -0.5 }} />}
          >
            Open
          </Button>
        }
      />

      <CardContent>
        {order.isLoading && <Skeleton height={96} />}

        {order.isError && (
          <Alert severity="error" sx={{ typography: 'caption' }}>
            {order.error instanceof Error ? order.error.message : 'Failed to load order'}
          </Alert>
        )}

        {order.data && (
          <Stack spacing={1.5}>
            <Row label="Order" value={order.data.orderNumber} />
            <Row label="Status" value={<Label variant="soft">{order.data.status}</Label>} />
            <Row
              label="Payment"
              value={`${order.data.payment.mode} · ${order.data.payment.status}`}
            />
            <Row label="Escrow" value={<Label variant="soft">{order.data.escrowStatus}</Label>} />
            <Row label="Total" value={formatInr(order.data.totalInr)} />
            <Row label="Buyer" value={buyer.data?.name ?? '—'} />

            <Divider sx={{ borderStyle: 'dashed' }} />

            <Typography variant="caption" sx={{ color: 'text.disabled' }}>
              Items
            </Typography>
            <Stack spacing={0.75}>
              {order.data.items.slice(0, 5).map((it, i) => (
                <Stack
                  key={it.id ?? i}
                  direction="row"
                  spacing={1}
                  justifyContent="space-between"
                  sx={{ typography: 'caption' }}
                >
                  <Box
                    component="span"
                    sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  >
                    {it.name} ×{it.quantity}
                  </Box>
                  <Box component="span" sx={{ color: 'text.disabled', flexShrink: 0 }}>
                    {formatInr(it.subtotalInr)}
                  </Box>
                </Stack>
              ))}
              {order.data.items.length > 5 && (
                <Typography variant="caption" sx={{ color: 'text.disabled' }}>
                  +{order.data.items.length - 5} more
                </Typography>
              )}
            </Stack>
          </Stack>
        )}
      </CardContent>
    </Card>
  );
};

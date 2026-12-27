"use client";

import { LeftOutlined, SwapOutlined } from "@ant-design/icons";
import type { components } from "@crm/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Checkbox,
  Drawer,
  Empty,
  Input,
  Modal,
  Select,
  Spin,
} from "antd";
import { useEffect, useState } from "react";
import { OVERLAY_SIZE } from "@/components/feedback/overlay-size";
import { StatusTag } from "@/components/workbench/status-tag";
import { dataOrThrow } from "@/features/objects/object-api";
import type {
  RuntimeObjectSchema,
  RecordSummary,
} from "@/features/objects/object-types";
import { browserApiClient } from "@/lib/api/browser-client";
import { toApiError } from "@/lib/api/api-error";
import type { DynamicFieldMember } from "./dynamic-field";
import { queryFields } from "./record-access";
import type { RecordApi } from "./record-api";
import { displayValue, RecordOwner } from "./record-display-value";
import styles from "./record-duplicates.module.css";

type Pair = components["schemas"]["DuplicatePairDto"];
type Ref = components["schemas"]["DuplicateSummaryDto"];
type Merge = components["schemas"]["MergeRecordsDto"];
const REASON_LIMIT = 200;
const endpoint =
  "/api/v1/workspaces/{tenantCode}/objects/{objectCode}/record-duplicates";

export function duplicateFields(schema: RuntimeObjectSchema) {
  return queryFields(schema).filter(
    (f) => !f.isSystem && ["TEXT", "PHONE", "EMAIL"].includes(f.type),
  );
}

interface Props {
  tenantCode: string;
  schema: RuntimeObjectSchema;
  members: DynamicFieldMember[];
  api: RecordApi;
  timeZone?: string;
  onClose: () => void;
  onAccessLost: () => void;
  onMerged: () => Promise<void>;
}

function useAccessDenied(error: unknown, onAccessLost: () => void) {
  const status = error && toApiError(error).status;
  const denied = status === 401 || status === 403;
  useEffect(() => {
    if (denied) onAccessLost();
  }, [denied, onAccessLost]);
  return denied;
}

function Candidate({
  pair,
  members,
  compare,
}: {
  pair: Pair;
  members: DynamicFieldMember[];
  compare: () => void;
}) {
  const { first, other, match, differenceCount } = pair;
  const bothLinked = first.blockers.length > 0 && other.blockers.length > 0;
  const linked = first.blockers.length
    ? first
    : other.blockers.length
      ? other
      : null;
  const sameTitle = first.title === other.title;
  const id = "duplicate-" + other.recordId;
  return (
    <li>
      <div className={styles.candidate} id={id}>
        <div className={styles.match}>
          <strong>{match}</strong>
          {sameTitle && first.title !== match && <span>{first.title}</span>}
          <span className={styles.hint}>
            {differenceCount ? `${differenceCount} 个字段不同` : "可见字段一致"}
          </span>
          {bothLinked ? (
            <StatusTag tone="warning">仅可查看</StatusTag>
          ) : linked ? (
            <StatusTag tone="info">仅可保留 #{linked.recordNo}</StatusTag>
          ) : (
            <StatusTag>可合并</StatusTag>
          )}
        </div>
        <div className={styles.records}>
          {[first, other].map((row) => (
            <div key={row.recordId}>
              {!sameTitle && <div>{row.title}</div>}
              <div className={styles.identity}>
                <span>#{row.recordNo}</span>
                {row.inPublicPool ? (
                  "公海"
                ) : (
                  <RecordOwner
                    ownerMemberId={row.ownerMemberId}
                    members={members}
                  />
                )}
                <span className={styles.hint}>
                  {row.blockers.length ? row.blockers.join("、") : "无关联业务"}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
      <Button aria-describedby={id} onClick={compare}>
        对照
      </Button>
    </li>
  );
}

export function RecordDuplicatesDrawer(props: Props) {
  const { tenantCode, schema, onClose, onMerged } = props;
  const objectCode = schema.object.code;
  const params = { path: { tenantCode, objectCode } };
  const fields = duplicateFields(schema);
  const [fieldKey, setFieldKey] = useState(
    () =>
      fields.find((f) => f.type === "PHONE")?.fieldKey ??
      fields.find((f) => f.type === "EMAIL")?.fieldKey ??
      fields[0].fieldKey,
  );
  const [page, setPage] = useState(0);
  const [pair, setPair] = useState<Pair>();
  const [notice, setNotice] = useState("");
  const client = useQueryClient();
  const [revoked, setRevoked] = useState(false);
  function revoke() {
    if (revoked) return;
    setRevoked(true);
    for (const kind of ["duplicates", "duplicate-details"]) {
      client.removeQueries({
        queryKey: ["workspace", tenantCode, kind, objectCode],
      });
    }
    props.onAccessLost();
  }
  const scan = useQuery({
    queryKey: [
      "workspace",
      tenantCode,
      "duplicates",
      objectCode,
      schema.publication.number,
      fieldKey,
      page,
    ],
    enabled: page > 0 && !revoked,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async ({ signal }) =>
      dataOrThrow(
        await browserApiClient.POST(`${endpoint}/scan`, {
          params,
          body: {
            fieldKey,
            page,
            publicationNumber: schema.publication.number,
          },
          signal,
        }),
      ),
  });
  const merge = useMutation({
    mutationFn: async (body: Merge) =>
      dataOrThrow(
        await browserApiClient.POST(`${endpoint}/merge`, { params, body }),
      ),
    retry: false,
    onSuccess: async (result) => {
      setNotice(
        `已保留 #${result.recordNo}「${result.title}」，重复项已移入回收站。`,
      );
      setPair(undefined);
      if (page > 1) setPage(1);
      else await scan.refetch();
      await onMerged();
    },
  });
  const denied = useAccessDenied(scan.error ?? merge.error, revoke);
  if (denied || revoked) return null;
  function back() {
    setPair(undefined);
    if (merge.isError) void scan.refetch();
    merge.reset();
  }
  return (
    <Drawer
      open
      size={OVERLAY_SIZE.wide}
      title={schema.object.name + " · 查重与合并"}
      onClose={() => {
        if (!merge.isPending) onClose();
      }}
    >
      {pair && scan.data ? (
        <CompareRecords
          {...props}
          onAccessLost={revoke}
          pair={pair}
          fieldKey={fieldKey}
          publicationId={scan.data.publicationId}
          onBack={back}
          pending={merge.isPending}
          submit={(body) => merge.mutate(body)}
          error={merge.error ? toApiError(merge.error).message : undefined}
        />
      ) : (
        <div className={styles.stack}>
          <div className={styles.toolbar}>
            <label htmlFor="duplicate-match">查重字段</label>
            <Select
              id="duplicate-match"
              className={styles.select}
              value={fieldKey}
              options={fields.map((f) => ({
                label: f.label,
                value: f.fieldKey,
              }))}
              onChange={(key) => {
                setFieldKey(key);
                setPage(0);
                setNotice("");
              }}
            />
            <Button
              type="primary"
              loading={scan.isFetching}
              onClick={() => {
                setNotice("");
                if (page === 1) void scan.refetch();
                else setPage(1);
              }}
            >
              {page ? "重新查重" : "开始查重"}
            </Button>
          </div>
          <p className={styles.hint}>
            整表精确匹配，包含公海，跳过空值和回收站。多条记录匹配时，逐条与编号最小的一条对照。
          </p>
          {notice && <Alert type="success" showIcon title={notice} />}
          {scan.isError && (
            <Alert
              type="error"
              showIcon
              title={toApiError(scan.error).message}
            />
          )}
          {scan.isFetching ? (
            <Spin />
          ) : (
            page > 0 &&
            scan.data &&
            !scan.isError && (
              <>
                {scan.data.items.length ? (
                  <ul className={styles.pairs}>
                    {scan.data.items.map((item) => (
                      <Candidate
                        key={item.other.recordId}
                        pair={item}
                        members={props.members}
                        compare={() => {
                          setNotice("");
                          merge.reset();
                          setPair(item);
                        }}
                      />
                    ))}
                  </ul>
                ) : (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={
                      page === 1 ? "未发现相同值" : "本页已没有待核对的记录"
                    }
                  />
                )}
                {(page > 1 || scan.data.hasMore) && (
                  <div className={styles.actions}>
                    <Button
                      disabled={page === 1}
                      onClick={() => setPage(page - 1)}
                    >
                      上一页
                    </Button>
                    第 {page} 页
                    <Button
                      disabled={!scan.data.hasMore}
                      onClick={() => setPage(page + 1)}
                    >
                      下一页
                    </Button>
                  </div>
                )}
              </>
            )
          )}
        </div>
      )}
    </Drawer>
  );
}

function CompareRecords({
  tenantCode,
  schema,
  members,
  api,
  timeZone,
  pair,
  fieldKey,
  publicationId,
  onAccessLost,
  onBack,
  pending,
  submit,
  error,
}: Props & {
  pair: Pair;
  fieldKey: string;
  publicationId: string;
  onBack: () => void;
  pending: boolean;
  submit: (input: Merge) => void;
  error?: string;
}) {
  const code = schema.object.code;
  const [reverse, setReverse] = useState(false);
  const [take, setTake] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState(false);
  const details = useQuery({
    queryKey: [
      "workspace",
      tenantCode,
      "duplicate-details",
      code,
      pair.first.recordId,
      pair.other.recordId,
    ],
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: () =>
      Promise.all(
        [pair.first, pair.other].map((row) =>
          api.detail(tenantCode, code, row.recordId),
        ),
      ),
  });
  if (useAccessDenied(details.error, onAccessLost)) return null;
  const back = (
    <Button
      type="link"
      icon={<LeftOutlined aria-hidden />}
      disabled={pending}
      onClick={onBack}
    >
      返回候选列表
    </Button>
  );
  if (details.isError)
    return (
      <>
        {back}
        <Alert type="error" title={toApiError(details.error).message} />
      </>
    );
  if (!details.data)
    return (
      <>
        {back}
        <Spin />
      </>
    );
  const [a, b] = details.data;
  if (
    a.version !== pair.first.version ||
    b.version !== pair.other.version ||
    a.values[fieldKey] !== pair.match ||
    b.values[fieldKey] !== pair.match
  )
    return (
      <>
        {back}
        <Alert type="warning" title="记录已变化，请返回列表重新查重。" />
      </>
    );
  const [keep, drop] = reverse ? [b, a] : [a, b];
  const [primary, extra] = reverse
    ? [pair.other, pair.first]
    : [pair.first, pair.other];
  const blocked = extra.blockers.length > 0;
  const expired = extra.blockers.includes("归属期限已到");
  const fields = schema.fields.filter(
    (f) =>
      f.type !== "ATTACHMENT" &&
      f.access !== "HIDDEN" &&
      f.fieldKey !== fieldKey &&
      JSON.stringify(keep.values[f.fieldKey]) !==
        JSON.stringify(drop.values[f.fieldKey]),
  );
  const matchLabel = schema.fields.find((f) => f.fieldKey === fieldKey)?.label;
  const chosen = fields
    .filter((f) => take.includes(f.fieldKey))
    .map((f) => f.label);
  function heading(row: RecordSummary, ref: Ref, caption: string) {
    return (
      <>
        <strong>
          {caption} #{ref.recordNo}
        </strong>
        {ref.title !== pair.match && <div>{ref.title}</div>}
        {row.inPublicPool ? (
          "公海"
        ) : (
          <RecordOwner ownerMemberId={row.ownerMemberId} members={members} />
        )}
        {ref.blockers.length > 0 && (
          <div className={styles.hint}>{ref.blockers.join("、")}</div>
        )}
      </>
    );
  }
  return (
    <div className={styles.stack}>
      <div className={styles.toolbar}>
        {back}
        <Button
          icon={<SwapOutlined aria-hidden />}
          disabled={pending}
          onClick={() => {
            setReverse(!reverse);
            setTake([]);
            setReason("");
          }}
        >
          交换保留项
        </Button>
      </div>
      <div className={styles.match}>
        <strong>{pair.match}</strong>
        <span className={styles.hint}>
          {matchLabel}相同 ·{" "}
          {fields.length ? `${fields.length} 个字段不同` : "可见字段一致"}
        </span>
      </div>
      {blocked ? (
        <Alert
          type="warning"
          showIcon
          title={
            expired
              ? "重复项归属期限已到，无法移入回收站"
              : `重复项关联了${extra.blockers.join("、")}，无法移入回收站`
          }
          description={
            expired || primary.blockers.includes("归属期限已到")
              ? "请等待公海回收后重新查重。"
              : primary.blockers.length
                ? "两条都有关联业务，无法合并。"
                : `请先交换保留项，保留 #${extra.recordNo} 和原有关联业务。`
          }
        />
      ) : (
        <p className={styles.hint}>
          {fields.length > 0 && "默认保留左侧内容，勾选右侧字段可替换对应值。"}
          负责人、归属和业务状态沿用保留项。
        </p>
      )}
      <table className={styles.compare} aria-label="记录差异">
        <thead>
          <tr>
            <th scope="col">字段</th>
            <th scope="col">{heading(keep, primary, "保留")}</th>
            <th scope="col">{heading(drop, extra, "重复")}</th>
          </tr>
        </thead>
        <tbody>
          {fields.map((f) => {
            const k = f.fieldKey,
              v = drop.values[k],
              active = take.includes(k);
            const canTake =
              !blocked &&
              !f.isSystem &&
              f.access === "EDIT" &&
              v != null &&
              v !== "" &&
              !(Array.isArray(v) && v.length === 0);
            const format = (x: unknown) =>
              f.type === "MONEY" && x != null
                ? String(x)
                : displayValue(f, x, members, timeZone);
            return (
              <tr key={k}>
                <th scope="row">
                  {f.label}
                  {canTake && (
                    <div className={styles.chosen} data-replaced={active}>
                      {active
                        ? `采用 #${extra.recordNo}`
                        : `保留 #${primary.recordNo}`}
                    </div>
                  )}
                </th>
                <td data-choice={!blocked && !active}>
                  {format(keep.values[k])}
                </td>
                <td data-choice={active}>
                  {canTake ? (
                    <Checkbox
                      checked={active}
                      aria-label={`采用重复项的${f.label}`}
                      disabled={pending}
                      onChange={() =>
                        setTake(
                          active ? take.filter((t) => t !== k) : [...take, k],
                        )
                      }
                    >
                      {format(v)}
                    </Checkbox>
                  ) : (
                    format(v)
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!blocked && (
        <>
          <div className={styles.outcome} aria-live="polite">
            <strong>
              保留 #{primary.recordNo}，将 #{extra.recordNo} 移入回收站
            </strong>
            <div className={styles.hint}>
              {chosen.length
                ? `替换 ${chosen.length} 个字段 · ${chosen.join("、")}`
                : "保留项的全部字段保持不变"}
            </div>
          </div>
          <div>
            <div className={styles.reasonHeading}>
              <label htmlFor="duplicate-reason">合并原因</label>
              <span className={styles.hint}>
                {reason.length} / {REASON_LIMIT}
              </span>
            </div>
            <Input.TextArea
              id="duplicate-reason"
              aria-label="合并原因"
              required
              maxLength={REASON_LIMIT}
              rows={3}
              value={reason}
              placeholder="请说明确认两条记录重复的依据，原因将写入公司审计"
              disabled={pending}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          {error && (
            <Alert
              type="error"
              title={error}
              description="请返回列表重新核对。"
            />
          )}
          <div className={styles.actions}>
            <Button
              type="primary"
              disabled={!reason.trim() || !!error}
              loading={pending}
              onClick={() => setConfirm(true)}
            >
              核对合并结果
            </Button>
          </div>
          <Modal
            open={confirm}
            width={OVERLAY_SIZE.confirm}
            title={`保留 #${primary.recordNo}，将 #${extra.recordNo} 移入回收站？`}
            okText="确认合并"
            cancelText="继续核对"
            onCancel={() => setConfirm(false)}
            onOk={() => {
              setConfirm(false);
              submit({
                publicationId,
                fieldKey,
                keep: { recordId: keep.id, version: keep.version },
                duplicate: { recordId: drop.id, version: drop.version },
                takeFields: take,
                reason: reason.trim(),
              });
            }}
          >
            <p>
              {chosen.length
                ? `将采用重复项的${chosen.join("、")}，可能触发字段自动化。`
                : "保留项的全部字段保持不变。"}
            </p>
            <p>回收站可以单独恢复重复项，但不会撤销保留项的字段修改。</p>
          </Modal>
        </>
      )}
    </div>
  );
}

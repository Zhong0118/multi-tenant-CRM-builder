"use client";

import type { components } from "@crm/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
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
import { useState } from "react";
import { OVERLAY_SIZE } from "@/components/feedback/overlay-size";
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
  onMerged: () => Promise<void>;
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
    enabled: page > 0,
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
  const label = fields.find((f) => f.fieldKey === fieldKey)?.label;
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
            检查整张表，含公海，跳过空值与回收站。只列出字段值完全相同的记录。相同值超过两条时，按编号与最早一条逐一对照。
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
                      <li key={item.other.recordId}>
                        <div>
                          <strong>
                            {label}相同 · {item.match}
                          </strong>
                          <div className={styles.hint}>
                            #{item.first.recordNo} {item.first.title}　/　#
                            {item.other.recordNo} {item.other.title}
                          </div>
                          {item.first.blockers.length > 0 &&
                            item.other.blockers.length > 0 && (
                              <span className={styles.warning}>
                                两条均有关联业务，只能查看
                              </span>
                            )}
                        </div>
                        <Button
                          onClick={() => {
                            setNotice("");
                            merge.reset();
                            setPair(item);
                          }}
                        >
                          对照
                        </Button>
                      </li>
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
  const back = (
    <Button type="link" disabled={pending} onClick={onBack}>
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
  const fields = schema.fields.filter(
    (f) =>
      f.type !== "ATTACHMENT" &&
      f.access !== "HIDDEN" &&
      (f.fieldKey === fieldKey ||
        JSON.stringify(keep.values[f.fieldKey]) !==
          JSON.stringify(drop.values[f.fieldKey])),
  );
  function heading(row: RecordSummary, ref: Ref, caption: string) {
    return (
      <>
        <strong>
          {caption} #{ref.recordNo}
        </strong>
        <div>{ref.title}</div>
        {row.inPublicPool ? (
          "公海"
        ) : (
          <RecordOwner ownerMemberId={row.ownerMemberId} members={members} />
        )}
        {ref.blockers.length > 0 && (
          <div className={styles.hint}>关联了{ref.blockers.join("、")}</div>
        )}
      </>
    );
  }
  return (
    <div className={styles.stack}>
      <div className={styles.toolbar}>
        {back}
        <Button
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
      <p className={styles.hint}>
        下方显示查重字段和不同的值。默认保留左侧内容，勾选后改用右侧的值。负责人、归属与业务状态沿用保留项。
      </p>
      {blocked && (
        <Alert
          type="warning"
          showIcon
          title={`重复项关联了${extra.blockers.join("、")}，禁止移入回收站。`}
          description={
            primary.blockers.length
              ? "两条都有关联业务，无法合并。"
              : "如需保留有关联业务的记录，可交换保留项。"
          }
        />
      )}
      <table className={styles.compare}>
        <thead>
          <tr>
            <th>字段</th>
            <th>{heading(keep, primary, "保留")}</th>
            <th>{heading(drop, extra, "重复")}</th>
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
              k !== fieldKey &&
              v != null &&
              v !== "";
            const format = (x: unknown) =>
              f.type === "MONEY" && x != null
                ? String(x)
                : displayValue(f, x, members, timeZone);
            return (
              <tr key={k}>
                <th scope="row">{f.label}</th>
                <td data-choice={!active}>{format(keep.values[k])}</td>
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
          <Input.TextArea
            aria-label="合并原因"
            maxLength={200}
            showCount
            value={reason}
            placeholder="填写合并原因，供管理员日后核对"
            disabled={pending}
            onChange={(e) => setReason(e.target.value)}
          />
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
              {take.length
                ? `将采用重复项的${fields
                    .filter((f) => take.includes(f.fieldKey))
                    .map((f) => f.label)
                    .join("、")}，可能触发字段自动化。`
                : "保留项的全部字段保持不变。"}
            </p>
            <p>回收站可以单独恢复重复项，但不会撤销保留项的字段修改。</p>
          </Modal>
        </>
      )}
    </div>
  );
}

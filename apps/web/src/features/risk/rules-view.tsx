"use client";

import type { RiskLevel } from "@suitrade/shared";
import { riskLevels } from "@suitrade/shared";
import type { RiskRuleRecord } from "@suitrade/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageError, PageSkeleton } from "@/features/businesses/states";
import { RiskPage, SeverityBadge, errorText, formatDate, selectClass, useSession } from "./common";

type Draft = { configuration: string; severity: RiskLevel; scoreWeight: string; reason: string };

export function RulesView() {
  const queryClient = useQueryClient();
  const session = useSession();
  const isAdmin = session.data?.user.platformRole === "PLATFORM_ADMIN";
  const rules = useQuery({ queryKey: ["risk", "rules"], queryFn: () => api<{ rules: RiskRuleRecord[] }>("/api/admin/risk/rules") });
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>({ configuration: "{}", severity: "MEDIUM", scoreWeight: "0", reason: "" });

  const save = useMutation({
    mutationFn: (input: { id: string; body: Record<string, unknown>; disable?: boolean }) =>
      api(input.disable ? `/api/admin/risk/rules/${input.id}/disable` : `/api/admin/risk/rules/${input.id}`, {
        method: input.disable ? "POST" : "PATCH",
        body: JSON.stringify(input.body),
      }),
    onSuccess: async () => {
      setEditing(null);
      toast.success("Rule saved. The change is versioned and audited.");
      await queryClient.invalidateQueries({ queryKey: ["risk", "rules"] });
    },
    onError: (error) => toast.error(errorText(error, "The rule could not be saved")),
  });

  function startEdit(rule: RiskRuleRecord) {
    setEditing(rule.id);
    setDraft({ configuration: JSON.stringify(rule.configuration, null, 2), severity: rule.severity, scoreWeight: String(rule.scoreWeight), reason: "" });
  }

  function submit(rule: RiskRuleRecord) {
    let configuration: unknown;
    try {
      configuration = JSON.parse(draft.configuration);
    } catch {
      toast.error("The configuration is not valid JSON");
      return;
    }
    save.mutate({ id: rule.id, body: { configuration, severity: draft.severity, scoreWeight: Number(draft.scoreWeight), reason: draft.reason } });
  }

  return (
    <RiskPage title="Monitoring rules">
      <Card className="p-5 text-sm">
        These thresholds are platform defaults chosen as starting points for review. They are not AML standards and should be
        tuned with the compliance function. {isAdmin ? "Every change needs a reason, is validated on the server and is audited with the previous values." : "Only platform administrators can change rules."}
      </Card>
      {rules.isLoading ? <PageSkeleton /> : null}
      {rules.isError ? <PageError message={errorText(rules.error, "Rules could not be loaded")} /> : null}
      <div className="space-y-3">
        {rules.data?.rules.map((rule) => (
          <Card key={rule.id} className="p-4">
            <div className="flex flex-wrap items-center gap-2">
              <SeverityBadge level={rule.severity} />
              <span className="font-medium">{rule.ruleName}</span>
              <Badge tone={rule.enabled ? "success" : "neutral"}>{rule.enabled ? "Enabled" : "Disabled"}</Badge>
              <span className="text-xs text-muted-foreground">{rule.ruleType} · weight {rule.scoreWeight} · v{rule.version} · applies to {rule.appliesTo.join(", ")} · updated {formatDate(rule.updatedAt)}</span>
            </div>
            <p className="mt-2 text-sm">{rule.description}</p>
            <pre className="mt-2 overflow-x-auto rounded-md bg-muted p-2 text-xs">{JSON.stringify(rule.configuration)}</pre>
            {isAdmin && editing !== rule.id ? (
              <div className="mt-2 flex gap-2">
                <Button variant="outline" onClick={() => startEdit(rule)}>Edit</Button>
                {rule.enabled ? (
                  <Button
                    variant="outline"
                    onClick={() => {
                      const reason = window.prompt("Reason for disabling this rule (at least 10 characters)") ?? "";
                      if (reason.trim().length >= 10) save.mutate({ id: rule.id, body: { reason }, disable: true });
                    }}
                  >
                    Disable
                  </Button>
                ) : (
                  <Button variant="outline" onClick={() => { startEdit(rule); }}>Re-enable…</Button>
                )}
              </div>
            ) : null}
            {isAdmin && editing === rule.id ? (
              <div className="mt-3 space-y-3">
                <div className="space-y-1">
                  <Label htmlFor={`config-${rule.id}`}>Configuration (JSON)</Label>
                  <textarea id={`config-${rule.id}`} className="min-h-28 w-full rounded-md border border-border bg-card p-3 font-mono text-xs" value={draft.configuration} onChange={(event) => setDraft({ ...draft, configuration: event.target.value })} />
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <Label htmlFor={`severity-${rule.id}`}>Severity</Label>
                    <select id={`severity-${rule.id}`} className={selectClass} value={draft.severity} onChange={(event) => setDraft({ ...draft, severity: event.target.value as RiskLevel })}>
                      {riskLevels.map((level) => <option key={level} value={level}>{level}</option>)}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`weight-${rule.id}`}>Score weight (0–100)</Label>
                    <Input id={`weight-${rule.id}`} inputMode="numeric" value={draft.scoreWeight} onChange={(event) => setDraft({ ...draft, scoreWeight: event.target.value })} />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor={`reason-${rule.id}`}>Reason</Label>
                    <Input id={`reason-${rule.id}`} value={draft.reason} onChange={(event) => setDraft({ ...draft, reason: event.target.value })} />
                  </div>
                </div>
                <div className="flex gap-2">
                  <Button disabled={draft.reason.trim().length < 10 || save.isPending} onClick={() => submit(rule)}>Save</Button>
                  {!rule.enabled ? (
                    <Button variant="outline" disabled={draft.reason.trim().length < 10 || save.isPending} onClick={() => save.mutate({ id: rule.id, body: { enabled: true, reason: draft.reason } })}>Enable</Button>
                  ) : null}
                  <Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
                </div>
              </div>
            ) : null}
          </Card>
        ))}
      </div>
    </RiskPage>
  );
}

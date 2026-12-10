import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import test from "node:test";
import { getFanPointsIntegrationConfig } from "./support/fan-points-integration-guard.ts";

const integrationEnabled = process.env.RUN_FAN_POINTS_INTEGRATION === "1";

const CLEANUP_PHASES = {
  claims: 0,
  redeems: 1,
  points: 2,
  users: 3,
} as const;

type CleanupPhase = (typeof CLEANUP_PHASES)[keyof typeof CLEANUP_PHASES];

type CleanupState =
  | "registered"
  | "settled-success"
  | "settled-retryable-failure"
  | "settled-nonretryable-failure"
  | "uncertain"
  | "blocked";

interface CleanupTaskDefinition {
  key: string;
  phase: CleanupPhase;
  label: string;
  verify: () => Promise<boolean>;
  remove: () => Promise<void>;
}

interface CleanupTask extends CleanupTaskDefinition {
  state: CleanupState;
}

interface DiscoveryBatch {
  tasks: CleanupTaskDefinition[];
  failure?: string;
}

const CLEANUP_TIMEOUT_MS = 30_000;
const DISCOVERY_ROW_LIMIT = 200;
const CLEANUP_MAX_ATTEMPTS = 2;

class CleanupTimeoutError extends Error {
  name = "CleanupTimeoutError";
}

class CleanupRetryRequiredError extends Error {
  name = "CleanupRetryRequiredError";
}

type CleanupErrorClass = "retryable" | "uncertain" | "nonretryable";

function cleanupErrorName(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const candidate = error as { name?: unknown };
    if (typeof candidate.name === "string" && candidate.name.length > 0) {
      return candidate.name;
    }
  }
  return "UnknownError";
}

function assertSpendFailure(
  error: unknown,
  expectedMessage: string,
  label: string,
): void {
  assert.ok(error, `${label} should be rejected`);
  const message =
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string"
      ? (error as { message: string }).message
      : "";
  assert.ok(
    message.includes(expectedMessage),
    `${label} should fail because "${expectedMessage}", got "${message}"`,
  );
}

function classifyCleanupError(error: unknown): CleanupErrorClass {
  if (error instanceof CleanupRetryRequiredError) return "retryable";
  if (error instanceof CleanupTimeoutError) return "uncertain";
  if (typeof error !== "object" || error === null) return "uncertain";
  const status = (error as { status?: unknown }).status;
  if (typeof status !== "number" || status === 0) return "uncertain";
  if (status >= 500 && status < 600) return "retryable";
  return "nonretryable";
}

function isAuthUserNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const candidate = error as { status?: unknown; code?: unknown };
  return candidate.status === 404 && candidate.code === "user_not_found";
}

function cleanupPhaseName(phase: CleanupPhase): string {
  switch (phase) {
    case CLEANUP_PHASES.claims:
      return "claims";
    case CLEANUP_PHASES.redeems:
      return "redeems";
    case CLEANUP_PHASES.points:
      return "fan points";
    case CLEANUP_PHASES.users:
      return "auth users";
  }
}

async function withTimeout<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CleanupTimeoutError()), CLEANUP_TIMEOUT_MS);
  });
  try {
    return await Promise.race([operation, deadline]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function runAttempt(task: CleanupTask): Promise<void> {
  const operation = (async () => {
    const exists = await withTimeout(task.verify());
    if (!exists) {
      task.state = "settled-success";
      return;
    }
    await withTimeout(task.remove());
    const stillExists = await withTimeout(task.verify());
    if (stillExists) throw new CleanupRetryRequiredError();
    task.state = "settled-success";
  })();

  try {
    await operation;
  } catch (error) {
    const classification = classifyCleanupError(error);
    if (classification === "uncertain") {
      task.state = "uncertain";
    } else if (classification === "retryable") {
      task.state = "settled-retryable-failure";
    } else {
      task.state = "settled-nonretryable-failure";
    }
    throw error;
  }
}

async function runCleanupTasks(tasks: CleanupTask[]): Promise<string[]> {
  const failures: string[] = [];
  const phaseOrder = [
    CLEANUP_PHASES.claims,
    CLEANUP_PHASES.redeems,
    CLEANUP_PHASES.points,
    CLEANUP_PHASES.users,
  ] as const;

  for (const phase of phaseOrder) {
    const phaseTasks = tasks.filter((task) => task.phase === phase);
    if (phaseTasks.length === 0) continue;

    const retryQueue: CleanupTask[] = [];
    for (let attempt = 0; attempt < CLEANUP_MAX_ATTEMPTS; attempt++) {
      const pending = attempt === 0 ? [...phaseTasks] : [...retryQueue];
      if (pending.length === 0) break;
      retryQueue.length = 0;

      for (const task of pending) {
        if (attempt > 0 && task.state !== "settled-retryable-failure") continue;
        try {
          await runAttempt(task);
        } catch (error) {
          failures.push(
            `${task.label}${attempt > 0 ? " retry" : ""} (${cleanupErrorName(error)})`,
          );
          if (task.state === "settled-retryable-failure") retryQueue.push(task);
        }
      }
    }

    const unresolved = phaseTasks.filter((task) => task.state !== "settled-success");
    if (unresolved.length === 0) continue;

    failures.push(`${cleanupPhaseName(phase)} cleanup unresolved; dependent cleanup skipped`);
    for (const task of tasks) {
      if (task.phase > phase && task.state === "registered") {
        task.state = "blocked";
      }
    }
    break;
  }

  for (const task of tasks) {
    if (task.state === "blocked") {
      failures.push(`${task.label} (CleanupBlocked)`);
    }
  }

  return failures;
}

async function createTestUser(
  url: string,
  serviceKey: string,
  label: string,
  testRunId: string,
) {
  const supabase = createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data, error } = await supabase.auth.admin.createUser({
    email: `${label}-${testRunId}@example.test`,
    email_confirm: true,
    user_metadata: { display_name: label, test_run_id: testRunId },
  });
  if (error) throw error;
  if (!data.user) throw new Error(`Could not create ${label} test user`);
  return data.user.id;
}

test(
  "fan points and redeem flows",
  { skip: integrationEnabled ? false : "set RUN_FAN_POINTS_INTEGRATION=1 with live test credentials" },
  async (t) => {
    const { url, serviceKey } = getFanPointsIntegrationConfig();
    const testRunId = randomUUID();
    const supabase = createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const expectedRedeemIds = new Set<string>();
    const cleanupTasks: CleanupTask[] = [];
    const cleanupKeys = new Set<string>();
    let cleanupRegistryFrozen = false;

    const registerCleanup = (task: CleanupTaskDefinition) => {
      if (cleanupRegistryFrozen) throw new Error("CleanupRegistryFrozen");
      if (cleanupKeys.has(task.key)) return;
      cleanupKeys.add(task.key);
      cleanupTasks.push({ ...task, state: "registered" });
    };

    const registerAuthUserCleanup = (userId: string, label: string) => {
      registerCleanup({
        key: `auth-user:${userId}`,
        phase: CLEANUP_PHASES.users,
        label,
        verify: async () => {
          try {
            const { data, error } = await supabase.auth.admin.getUserById(userId);
            if (error) throw error;
            if (!data.user) throw new Error("AuthUserLookupIncomplete");
            return true;
          } catch (error) {
            if (isAuthUserNotFound(error)) return false;
            throw error;
          }
        },
        remove: async () => {
          const { error } = await supabase.auth.admin.deleteUser(userId);
          if (error) throw error;
        },
      });
    };

    const fanPointCleanupTask = (
      rowId: string,
      creatorId: string,
      subscriberId: string,
      label: string,
    ): CleanupTaskDefinition => ({
      key: `fan-points:${rowId}`,
      phase: CLEANUP_PHASES.points,
      label,
      verify: async () => {
        const { data, error } = await supabase
          .from("fan_points")
          .select("id")
          .eq("id", rowId)
          .eq("creator_id", creatorId)
          .eq("subscriber_id", subscriberId)
          .maybeSingle();
        if (error) throw error;
        return data !== null;
      },
      remove: async () => {
        const { error } = await supabase
          .from("fan_points")
          .delete()
          .eq("id", rowId)
          .eq("creator_id", creatorId)
          .eq("subscriber_id", subscriberId);
        if (error) throw error;
      },
    });

    const registerFanPointCleanup = (
      rowId: string,
      creatorId: string,
      subscriberId: string,
      label: string,
    ) => {
      registerCleanup(fanPointCleanupTask(rowId, creatorId, subscriberId, label));
    };

    const redeemCleanupTask = (
      redeemId: string,
      creatorId: string,
      label: string,
    ): CleanupTaskDefinition => ({
      key: `redeem:${redeemId}`,
      phase: CLEANUP_PHASES.redeems,
      label,
      verify: async () => {
        const { data, error } = await supabase
          .from("redeems")
          .select("id")
          .eq("id", redeemId)
          .eq("creator_id", creatorId)
          .maybeSingle();
        if (error) throw error;
        return data !== null;
      },
      remove: async () => {
        const { error } = await supabase
          .from("redeems")
          .delete()
          .eq("id", redeemId)
          .eq("creator_id", creatorId);
        if (error) throw error;
      },
    });

    const registerRedeemCleanup = (redeemId: string, creatorId: string, label: string) => {
      registerCleanup(redeemCleanupTask(redeemId, creatorId, label));
    };

    const claimCleanupTask = (
      claimId: string,
      expectedRedeemId: string,
      creatorId: string,
      subscriberId: string,
      label: string,
    ): CleanupTaskDefinition => ({
      key: `claim:${claimId}:${expectedRedeemId}`,
      phase: CLEANUP_PHASES.claims,
      label,
      verify: async () => {
        const { data, error } = await supabase
          .from("redeem_claims")
          .select("id")
          .eq("id", claimId)
          .eq("redeem_id", expectedRedeemId)
          .eq("creator_id", creatorId)
          .eq("subscriber_id", subscriberId)
          .maybeSingle();
        if (error) throw error;
        return data !== null;
      },
      remove: async () => {
        const { error } = await supabase
          .from("redeem_claims")
          .delete()
          .eq("id", claimId)
          .eq("redeem_id", expectedRedeemId)
          .eq("creator_id", creatorId)
          .eq("subscriber_id", subscriberId);
        if (error) throw error;
      },
    });

    const registerClaimCleanup = (
      claimId: string,
      expectedRedeemId: string,
      creatorId: string,
      subscriberId: string,
      label: string,
    ) => {
      registerCleanup(
        claimCleanupTask(claimId, expectedRedeemId, creatorId, subscriberId, label),
      );
    };

    const reconcileRunOwnedResources = async (
      creatorId: string,
      subscriberId: string,
    ): Promise<string[]> => {
      const failures: string[] = [];

      const runDiscovery = async (
        label: string,
        discover: () => Promise<DiscoveryBatch>,
      ): Promise<CleanupTaskDefinition[]> => {
        const operation = Promise.resolve().then(discover);
        try {
          const batch = await withTimeout(operation);
          if (batch.failure) failures.push(`${label} (${batch.failure})`);
          return batch.tasks;
        } catch (error) {
          const timeoutSuffix =
            error instanceof CleanupTimeoutError ? "; late result not merged" : "";
          failures.push(`${label} (${cleanupErrorName(error)}${timeoutSuffix})`);
          if (error instanceof CleanupTimeoutError) {
            void operation.then(
              () => {
                failures.push(`${label} late result ignored`);
              },
              () => {
                failures.push(`${label} late failure ignored`);
              },
            );
          }
          return [];
        }
      };

      const fanPointTasks = await runDiscovery("fan points discovery", async () => {
        const tasks: CleanupTaskDefinition[] = [];
        const { data, error } = await supabase
          .from("fan_points")
          .select("id")
          .eq("creator_id", creatorId)
          .eq("subscriber_id", subscriberId)
          .limit(DISCOVERY_ROW_LIMIT + 1);
        if (error) throw error;
        const rows = data ?? [];
        for (const row of rows.slice(0, DISCOVERY_ROW_LIMIT)) {
          tasks.push(
            fanPointCleanupTask(row.id, creatorId, subscriberId, `fan points row ${row.id}`),
          );
        }
        if (rows.length > DISCOVERY_ROW_LIMIT) {
          return { tasks, failure: "DiscoveryLimitExceeded" };
        }
        return { tasks };
      });
      for (const task of fanPointTasks) registerCleanup(task);

      const redeemTasks = await runDiscovery("redeem discovery", async () => {
        const tasks: CleanupTaskDefinition[] = [];
        const { data, error } = await supabase
          .from("redeems")
          .select("id, creator_id")
          .eq("config->>test_run_id", testRunId)
          .eq("creator_id", creatorId)
          .limit(DISCOVERY_ROW_LIMIT + 1);
        if (error) throw error;
        const rows = data ?? [];
        for (const row of rows.slice(0, DISCOVERY_ROW_LIMIT)) {
          if (row.creator_id !== creatorId) continue;
          expectedRedeemIds.add(row.id);
          tasks.push(redeemCleanupTask(row.id, creatorId, `redeem ${row.id}`));
        }
        if (rows.length > DISCOVERY_ROW_LIMIT) {
          return { tasks, failure: "DiscoveryLimitExceeded" };
        }
        return { tasks };
      });
      for (const task of redeemTasks) registerCleanup(task);

      const claimTasks = await runDiscovery("claim discovery", async () => {
        const tasks: CleanupTaskDefinition[] = [];
        const { data, error } = await supabase
          .from("redeem_claims")
          .select("id, redeem_id, creator_id, subscriber_id")
          .eq("input_data->>test_run_id", testRunId)
          .limit(DISCOVERY_ROW_LIMIT + 1);
        if (error) throw error;
        const rows = data ?? [];
        for (const row of rows.slice(0, DISCOVERY_ROW_LIMIT)) {
          if (row.creator_id !== creatorId) continue;
          if (row.subscriber_id !== subscriberId) continue;
          if (typeof row.redeem_id !== "string") continue;
          tasks.push(
            claimCleanupTask(
              row.id,
              row.redeem_id,
              creatorId,
              subscriberId,
              `claim ${row.id}`,
            ),
          );
        }
        if (rows.length > DISCOVERY_ROW_LIMIT) {
          return { tasks, failure: "DiscoveryLimitExceeded" };
        }
        return { tasks };
      });
      for (const task of claimTasks) registerCleanup(task);

      if (failures.length > 0) {
        failures.push("reconciliation incomplete; late discovery results are not merged");
      }

      return failures;
    };

    let localCreatorId: string | undefined;
    let localSubscriberId: string | undefined;
    let testError: unknown;
    let cleanupFailures: string[] = [];

    try {
      const createdCreatorId = await createTestUser(
        url,
        serviceKey,
        "fan-points-creator",
        testRunId,
      );
      localCreatorId = createdCreatorId;
      registerAuthUserCleanup(createdCreatorId, "creator auth user");

      const createdSubscriberId = await createTestUser(
        url,
        serviceKey,
        "fan-points-subscriber",
        testRunId,
      );
      localSubscriberId = createdSubscriberId;
      registerAuthUserCleanup(createdSubscriberId, "subscriber auth user");
      t.diagnostic("test users created");

      const khrAward = await supabase.rpc("award_fan_points_on_donation", {
        p_creator_id: createdCreatorId,
        p_subscriber_id: createdSubscriberId,
        p_amount_khr: 5000,
        p_amount_usd: 0,
        p_payment_id: randomUUID(),
      });
      assert.ifError(khrAward.error);
      assert.equal(khrAward.data, 50000);

      const usdAward = await supabase.rpc("award_fan_points_on_donation", {
        p_creator_id: createdCreatorId,
        p_subscriber_id: createdSubscriberId,
        p_amount_khr: 0,
        p_amount_usd: 1.5,
        p_payment_id: randomUUID(),
      });
      assert.ifError(usdAward.error);
      assert.equal(usdAward.data, 60000);

      const balance = await supabase
        .from("fan_points")
        .select("id, balance, total_earned, total_spent")
        .eq("creator_id", createdCreatorId)
        .eq("subscriber_id", createdSubscriberId)
        .single();
      assert.ifError(balance.error);
      assert.ok(balance.data);
      registerFanPointCleanup(
        balance.data.id,
        createdCreatorId,
        createdSubscriberId,
        `fan points row ${balance.data.id}`,
      );
      assert.equal(balance.data.balance, 110000);
      assert.equal(balance.data.total_earned, 110000);
      assert.equal(balance.data.total_spent, 0);

      const redeem = await supabase
        .from("redeems")
        .insert({
          creator_id: createdCreatorId,
          title: "Custom Shoutout",
          description: "Get a personalized shoutout on stream",
          type: "text",
          cost: 10000,
          cooldown_seconds: 60,
          max_per_stream: 5,
          max_per_user_per_stream: 1,
          config: {
            display_duration: 8000,
            color: "#ff6b6b",
            test_run_id: testRunId,
          },
          status: "active",
        })
        .select()
        .single();
      assert.ifError(redeem.error);
      assert.ok(redeem.data);
      const redeemId = redeem.data.id as string;
      expectedRedeemIds.add(redeemId);
      registerRedeemCleanup(redeemId, createdCreatorId, `redeem ${redeemId}`);

      const spend = await supabase.rpc("spend_fan_points", {
        p_creator_id: createdCreatorId,
        p_redeem_id: redeemId,
        p_subscriber_id: createdSubscriberId,
        p_input_text: "Happy birthday!",
        p_input_data: { emoji: "🎉", test_run_id: testRunId },
      });
      assert.ifError(spend.error);
      assert.ok(spend.data);
      assert.equal(spend.data.status, "pending");
      assert.equal(spend.data.new_balance, 100000);
        if (typeof spend.data.claim_id === "string") {
          registerClaimCleanup(
            spend.data.claim_id,
            redeemId,
            createdCreatorId,
            createdSubscriberId,
            `claim ${spend.data.claim_id}`,
          );
        }


      const spentBalance = await supabase
        .from("fan_points")
        .select("balance, total_earned, total_spent")
        .eq("creator_id", createdCreatorId)
        .eq("subscriber_id", createdSubscriberId)
        .single();
      assert.ifError(spentBalance.error);
      assert.equal(spentBalance.data.balance, 100000);
      assert.equal(spentBalance.data.total_spent, 10000);

      const insufficientRedeem = await supabase
        .from("redeems")
        .insert({
          creator_id: createdCreatorId,
          title: "Unaffordable Redeem",
          type: "text",
          cost: 200000,
          config: { test_run_id: testRunId },
          status: "active",
        })
        .select()
        .single();
      assert.ifError(insufficientRedeem.error);
      assert.ok(insufficientRedeem.data);
      const insufficientRedeemId = insufficientRedeem.data.id as string;
      expectedRedeemIds.add(insufficientRedeemId);
      registerRedeemCleanup(
        insufficientRedeemId,
        createdCreatorId,
        `redeem ${insufficientRedeemId}`,
      );

      const insufficient = await supabase.rpc("spend_fan_points", {
        p_creator_id: createdCreatorId,
        p_redeem_id: insufficientRedeemId,
        p_subscriber_id: createdSubscriberId,
        p_input_text: "insufficient balance probe",
        p_input_data: { test_run_id: testRunId },
      });
      assertSpendFailure(
        insufficient.error,
        "Insufficient points",
        "insufficient balance spend",
      );

      const cheapRedeem = await supabase
        .from("redeems")
        .insert({
          creator_id: createdCreatorId,
          title: "Quick Emote",
          type: "text",
          cost: 1000,
          cooldown_seconds: 10,
          config: { test_run_id: testRunId },
          status: "active",
        })
        .select()
        .single();
      assert.ifError(cheapRedeem.error);
      assert.ok(cheapRedeem.data);
      const cheapRedeemId = cheapRedeem.data.id as string;
      expectedRedeemIds.add(cheapRedeemId);
      registerRedeemCleanup(cheapRedeemId, createdCreatorId, `redeem ${cheapRedeemId}`);

      const firstCheapSpend = await supabase.rpc("spend_fan_points", {
        p_creator_id: createdCreatorId,
        p_redeem_id: cheapRedeemId,
        p_subscriber_id: createdSubscriberId,
        p_input_text: "cheap redeem probe",
        p_input_data: { test_run_id: testRunId },
      });
      assert.ifError(firstCheapSpend.error);
      assert.ok(firstCheapSpend.data);
        if (typeof firstCheapSpend.data.claim_id === "string") {
          registerClaimCleanup(
            firstCheapSpend.data.claim_id,
            cheapRedeemId,
            createdCreatorId,
            createdSubscriberId,
            `claim ${firstCheapSpend.data.claim_id}`,
          );
        }


      const cooldownSpend = await supabase.rpc("spend_fan_points", {
        p_creator_id: createdCreatorId,
        p_redeem_id: cheapRedeemId,
        p_subscriber_id: createdSubscriberId,
        p_input_text: "cooldown probe",
        p_input_data: { test_run_id: testRunId },
      });
      assertSpendFailure(cooldownSpend.error, "On cooldown", "cooldown spend");

      const limitedRedeem = await supabase
        .from("redeems")
        .insert({
          creator_id: createdCreatorId,
          title: "Limited Redeem",
          type: "text",
          cost: 1000,
          max_per_stream: 2,
          config: { test_run_id: testRunId },
          status: "active",
        })
        .select()
        .single();
      assert.ifError(limitedRedeem.error);
      assert.ok(limitedRedeem.data);
      const limitedRedeemId = limitedRedeem.data.id as string;
      expectedRedeemIds.add(limitedRedeemId);
      registerRedeemCleanup(limitedRedeemId, createdCreatorId, `redeem ${limitedRedeemId}`);

      for (let i = 0; i < 2; i++) {
        const limitedSpend = await supabase.rpc("spend_fan_points", {
          p_creator_id: createdCreatorId,
          p_redeem_id: limitedRedeemId,
          p_subscriber_id: createdSubscriberId,
          p_input_text: `limited redeem probe ${i}`,
          p_input_data: { test_run_id: testRunId, iteration: i },
        });
        assert.ifError(limitedSpend.error);
        assert.ok(limitedSpend.data);
        if (typeof limitedSpend.data.claim_id === "string") {
          registerClaimCleanup(
            limitedSpend.data.claim_id,
            limitedRedeemId,
            createdCreatorId,
            createdSubscriberId,
            `claim ${limitedSpend.data.claim_id}`,
          );
        }
      }

      const overLimitSpend = await supabase.rpc("spend_fan_points", {
        p_creator_id: createdCreatorId,
        p_redeem_id: limitedRedeemId,
        p_subscriber_id: createdSubscriberId,
        p_input_text: "stream limit probe",
        p_input_data: { test_run_id: testRunId },
      });
      assertSpendFailure(
        overLimitSpend.error,
        "Stream limit reached",
        "per-stream limit spend",
      );

      const missingRedeem = await supabase.rpc("spend_fan_points", {
        p_creator_id: createdCreatorId,
        p_redeem_id: randomUUID(),
        p_subscriber_id: createdSubscriberId,
        p_input_text: "missing redeem probe",
        p_input_data: { test_run_id: testRunId },
      });
      assertSpendFailure(
        missingRedeem.error,
        "Redeem not found",
        "missing redeem spend",
      );

      const pausedRedeem = await supabase
        .from("redeems")
        .insert({
          creator_id: createdCreatorId,
          title: "Paused Redeem",
          type: "text",
          cost: 1000,
          config: { test_run_id: testRunId },
          status: "paused",
        })
        .select()
        .single();
      assert.ifError(pausedRedeem.error);
      assert.ok(pausedRedeem.data);
      const pausedRedeemId = pausedRedeem.data.id as string;
      expectedRedeemIds.add(pausedRedeemId);
      registerRedeemCleanup(pausedRedeemId, createdCreatorId, `redeem ${pausedRedeemId}`);

      const pausedSpend = await supabase.rpc("spend_fan_points", {
        p_creator_id: createdCreatorId,
        p_redeem_id: pausedRedeemId,
        p_subscriber_id: createdSubscriberId,
        p_input_text: "paused redeem probe",
        p_input_data: { test_run_id: testRunId },
      });
      assertSpendFailure(
        pausedSpend.error,
        "Redeem not active",
        "paused redeem spend",
      );

      const policies = await supabase
        .from("pg_policies")
        .select("*")
        .eq("tablename", "redeems");
      t.diagnostic(`redeem RLS policies visible: ${policies.data?.length ?? 0}`);
    } catch (error) {
      testError = error;
    } finally {
      let discoveryFailures: string[] = [];
      try {
        if (localCreatorId && localSubscriberId) {
          discoveryFailures = await reconcileRunOwnedResources(
            localCreatorId,
            localSubscriberId,
          );
        }
      } catch (error) {
        discoveryFailures = [`reconciliation (${cleanupErrorName(error)})`];
      }

      cleanupRegistryFrozen = true;
      cleanupFailures = [
        ...discoveryFailures,
        ...(await runCleanupTasks(cleanupTasks)),
      ];
      if (cleanupFailures.length > 0) {
        t.diagnostic(`fan-points integration cleanup failures: ${cleanupFailures.join("; ")}`);
      }
    }

    if (testError) throw testError;
    if (cleanupFailures.length > 0) {
      throw new Error(`fan-points integration cleanup failed: ${cleanupFailures.join("; ")}`);
    }
    t.diagnostic("test-scoped cleanup complete");
  },
);

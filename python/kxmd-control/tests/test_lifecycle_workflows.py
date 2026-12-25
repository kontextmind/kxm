"""Offline deterministic tests for Temporal Saga lifecycle workflows."""

from __future__ import annotations

import unittest

from kxmd_control import lifecycle_workflows as lw


def _sample_provision_input(slug: str = "alpha-app") -> lw.ProvisionWorkspaceInput:
    return lw.ProvisionWorkspaceInput(
        org_id="org-acme",
        workspace_slug=slug,
        owner_id="alice",
        plan_tier="pro",
        ro_base_version="base-2026.12.1",
        idempotency_key="idem-prov-001",
        vcpus=2,
        memory_mib=2048,
        disk_gib=32,
        ip_hint="198.51.100.10",
    )


class LifecycleWorkflowsTests(unittest.TestCase):
    def test_temporal_definitions_registered(self) -> None:
        wf_names = {cls.__name__ for cls in lw.LIFECYCLE_WORKFLOWS}
        self.assertEqual(
            wf_names,
            {
                "ProvisionWorkspaceSagaWorkflow",
                "DestroyWorkspaceSagaWorkflow",
                "DestroyTenantSagaWorkflow",
                "IdleWorkspaceSweepWorkflow",
            },
        )
        for cls in lw.LIFECYCLE_WORKFLOWS:
            self.assertTrue(hasattr(cls, "__temporal_workflow_definition"))
        for fn in lw.LIFECYCLE_ACTIVITIES:
            self.assertTrue(hasattr(fn, "__temporal_activity_definition"))

    def test_provision_saga_happy_path_order_and_resources(self) -> None:
        runner = lw.SagaRunner()
        res = runner.provision_workspace(_sample_provision_input())
        self.assertEqual(res.status, "succeeded")
        self.assertEqual(
            res.completed_steps,
            [
                "allocate_org_route",
                "prepare_cow_volume",
                "boot_microvm_ro_base",
                "activate_dynamic_edge",
            ],
        )
        self.assertEqual(res.compensated_steps, [])
        key = ("org-acme", "alpha-app")
        self.assertIn(key, runner.routes)
        self.assertIn(key, runner.quotas_held)
        self.assertIn(key, runner.cow_volumes)
        self.assertIn(key, runner.microvms)
        self.assertIn(key, runner.edge_routes)

    def test_provision_saga_compensates_in_reverse_at_every_step(self) -> None:
        cases = [
            ("allocate_org_route", [], []),
            ("prepare_cow_volume", ["allocate_org_route"], ["release_org_route"]),
            (
                "boot_microvm_ro_base",
                ["allocate_org_route", "prepare_cow_volume"],
                ["delete_cow_volume", "release_org_route"],
            ),
            (
                "activate_dynamic_edge",
                ["allocate_org_route", "prepare_cow_volume", "boot_microvm_ro_base"],
                ["terminate_microvm", "delete_cow_volume", "release_org_route"],
            ),
        ]
        for fail_step, expected_completed, expected_comp in cases:
            with self.subTest(fail_step=fail_step):
                runner = lw.SagaRunner(fail_at=fail_step)
                res = runner.provision_workspace(_sample_provision_input())
                self.assertEqual(res.status, "compensated")
                self.assertEqual(res.failed_step, fail_step)
                self.assertEqual(res.completed_steps, expected_completed)
                self.assertEqual(res.compensated_steps, expected_comp)
                # Zero orphan microVMs, routes, CoW volumes, edge routes, or quotas.
                self.assertEqual(runner.routes, set())
                self.assertEqual(runner.quotas_held, set())
                self.assertEqual(runner.cow_volumes, set())
                self.assertEqual(runner.microvms, set())
                self.assertEqual(runner.edge_routes, set())
                undo_calls = [entry.removeprefix("undo:") for entry in runner.call_log if entry.startswith("undo:")]
                self.assertEqual(undo_calls, expected_comp)

    def test_compensation_failure_continues_remaining_rollbacks(self) -> None:
        runner = lw.SagaRunner(
            fail_at="activate_dynamic_edge",
            fail_compensations={"delete_cow_volume"},
        )
        res = runner.provision_workspace(_sample_provision_input())
        self.assertEqual(res.status, "compensation_failed")
        self.assertEqual(res.compensated_steps, ["terminate_microvm", "release_org_route"])
        self.assertIn("delete_cow_volume", res.compensation_errors)
        self.assertEqual(runner.microvms, set())
        self.assertEqual(runner.routes, set())
        self.assertEqual(runner.quotas_held, set())

    def test_destroy_workspace_saga_snapshot_and_keep_cow(self) -> None:
        runner = lw.SagaRunner()
        runner.provision_workspace(_sample_provision_input("beta-app"))
        res = runner.destroy_workspace(
            lw.DestroyWorkspaceInput(
                org_id="org-acme",
                workspace_slug="beta-app",
                idempotency_key="idem-destroy-001",
                snapshot_before_destroy=True,
                keep_cow_volume=True,
            )
        )
        self.assertEqual(res.status, "succeeded")
        self.assertEqual(
            res.completed_steps,
            [
                "deactivate_dynamic_edge",
                "snapshot_cow_volume",
                "terminate_microvm",
                "release_org_route",
            ],
        )
        key = ("org-acme", "beta-app")
        self.assertEqual(len(runner.snapshots), 1)
        self.assertNotIn(key, runner.microvms)
        self.assertNotIn(key, runner.edge_routes)
        self.assertNotIn(key, runner.routes)
        self.assertIn(key, runner.cow_volumes)

    def test_destroy_tenant_saga_leaves_zero_orphans(self) -> None:
        runner = lw.SagaRunner()
        for slug in ("ws-one", "ws-two"):
            runner.provision_workspace(_sample_provision_input(slug))

        res = runner.destroy_tenant(
            lw.DestroyTenantInput(
                org_id="org-acme",
                workspace_slugs=("ws-one", "ws-two"),
                idempotency_key="idem-tenant-del-01",
            )
        )
        self.assertEqual(res.status, "succeeded")
        self.assertEqual(
            res.completed_steps,
            [
                "revoke_tenant_tokens",
                "destroy_tenant_workspace:ws-one",
                "destroy_tenant_workspace:ws-two",
                "cancel_tenant_billing",
                "purge_tenant_metadata",
            ],
        )
        self.assertEqual(runner.routes, set())
        self.assertEqual(runner.cow_volumes, set())
        self.assertEqual(runner.microvms, set())
        self.assertEqual(runner.edge_routes, set())
        self.assertEqual(runner.quotas_held, set())
        self.assertIn("org-acme", runner.revoked_orgs)
        self.assertIn("org-acme", runner.cancelled_billing)
        self.assertIn("org-acme", runner.purged_orgs)

    def test_idle_workspace_sweep_rules(self) -> None:
        runner = lw.SagaRunner()
        sweep = runner.sweep_idle_workspaces(
            lw.IdleWorkspaceSweepInput(
                candidates=(
                    lw.IdleWorkspaceCandidate("org-acme", "primary-idle", True, 180_000),
                    lw.IdleWorkspaceCandidate("org-acme", "primary-fresh", True, 90_000),
                    lw.IdleWorkspaceCandidate("org-acme", "secondary-idle", False, 90_000),
                    lw.IdleWorkspaceCandidate("org-acme", "pinned-ws", False, 200_000, pinned=True),
                    lw.IdleWorkspaceCandidate("org-acme", "canary-ws", False, 200_000, is_canary=True),
                    lw.IdleWorkspaceCandidate("org-acme", "busy-load", False, 200_000, load_1m=0.5),
                    lw.IdleWorkspaceCandidate("org-acme", "busy-conn", False, 200_000, active_connections=1),
                    lw.IdleWorkspaceCandidate("org-acme", "stopped-ws", False, 200_000, state="stopped"),
                )
            )
        )
        self.assertEqual(sweep["status"], "succeeded")
        self.assertEqual(
            sweep["stopped"],
            ["org-acme/primary-idle", "org-acme/secondary-idle"],
        )
        reasons = {d["workspaceSlug"]: d["reason"] for d in sweep["decisions"]}
        self.assertEqual(reasons["primary-fresh"], "within_idle_window")
        self.assertEqual(reasons["pinned-ws"], "pinned")
        self.assertEqual(reasons["canary-ws"], "canary")
        self.assertEqual(reasons["busy-load"], "busy")
        self.assertEqual(reasons["busy-conn"], "busy")
        self.assertEqual(reasons["stopped-ws"], "already_stopped")

    def test_plan_builders_and_validation_reject_bad_inputs(self) -> None:
        prov_plan = lw.build_provision_plan(_sample_provision_input())
        self.assertEqual([s["step"] for s in prov_plan], [pair[0] for pair in lw.PROVISION_STEPS])
        self.assertEqual([s["compensate"] for s in prov_plan], [pair[1] for pair in lw.PROVISION_STEPS])

        destroy_plan = lw.build_destroy_workspace_plan(
            lw.DestroyWorkspaceInput("org-acme", "alpha-app", "idem-d-001", snapshot_before_destroy=True)
        )
        self.assertIn("snapshot_cow_volume", [s["step"] for s in destroy_plan])

        tenant_plan = lw.build_destroy_tenant_plan(
            lw.DestroyTenantInput("org-acme", ("alpha-app",), "idem-t-001")
        )
        self.assertEqual(tenant_plan[0]["step"], "revoke_tenant_tokens")
        self.assertEqual(tenant_plan[-1]["step"], "purge_tenant_metadata")

        with self.assertRaises(lw.LifecycleValidationError):
            lw.ProvisionWorkspaceInput(
                org_id="org-acme",
                workspace_slug="../evil;id",
                owner_id="alice",
                plan_tier="pro",
                ro_base_version="v1",
                idempotency_key="idem-bad-1",
            ).validate()

        with self.assertRaises(lw.LifecycleValidationError):
            lw.DestroyTenantInput(
                org_id="org-acme",
                workspace_slugs=("dup-ws", "dup-ws"),
                idempotency_key="idem-bad-2",
            ).validate()

        with self.assertRaises(lw.LifecycleValidationError):
            lw.ProvisionWorkspaceInput(
                org_id="org-acme",
                workspace_slug="ok-ws",
                owner_id="alice",
                plan_tier="pro",
                ro_base_version="v1",
                idempotency_key="idem-bad-3",
                vcpus=True,  # type: ignore[arg-type]
            ).validate()


if __name__ == "__main__":
    unittest.main()

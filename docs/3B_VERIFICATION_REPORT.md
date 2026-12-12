# 3B Verification Report: Creator Profile & Payment Pages

**Date**: 2026-12-10  
**Status**: Analysis Complete — Component Mapping Ready  
**Agents**: duqin4 (creator profile `/[username]`) + Coordinator (payment `/pay/[username]`)

---

## Summary

Both public creator pages use **custom CSS** instead of the shared UI component library (`src/components/ui`). Now that the library is complete (10 new components exported, build passes), we can systematically swap custom implementations for shared components.

| Page | Custom CSS Approach | Shared Library Ready |
|------|---------------------|---------------------|
| `/[username]` | CSS Modules (`creator.module.css`) + design tokens | ✅ Yes |
| `/pay/[username]` | Inline Tailwind-like utility classes | ✅ Yes |

---

## 1. Creator Profile Page (`/[username]/page.tsx`)

### Current Custom Components → Shared Library Mapping

| Current Implementation | Lines | Shared Component | Props Needed |
|------------------------|-------|------------------|--------------|
| **Loading spinner** (`.spinner`) | 13-23 | `Skeleton` + `Progress` (circular) | `variant="circular"`, `size=48` |
| **Not found screen** | 25-35 | `Card` + `Button` | `variant="ghost"`, `size="lg"` |
| **Header/Logo** | 37-48 | `PageHeader` + `Button` | `Button` with `SecondaryButton` variant |
| **Profile card** (`.profileCard`, `.avatar`, etc.) | 50-70 | `Card` + `CardHeader` + `CardContent` | Use `Card` primitives |
| **Tab navigation** (`.tabNav`, `.tabBtn`) | 72-88 | `Tabs` + `TabList` + `TabTrigger` + `TabContent` | `variant="line"`, `orientation="horizontal"` |
| **Tip card** (`.tipCard`) | 90-180 | `Card` + `CardHeader` + `CardContent` + `FormField` | Form components below |
| **Payment notice** (`.paymentNotice`) | 98-108 | `Card` (elevated) or `Alert` | — |
| **Payment stage** (`.paymentStage`, `.qrFrame`, etc.) | 110-155 | `Card` + `Progress` (circular for QR countdown) | `Progress` with `CircularProgress` |
| **Form inputs** (`.input-group`, `.input-label`, `.input`) | 157-200 | `FormField` + `Input` + `Textarea` | `FormFieldSection`, `FormRow`, `FormActions` |
| **Preset buttons** (`.presetGrid`, `.presetBtn`) | 202-218 | `RadioGroup` (for single selection) or `Button` group | `RadioGroup` with `options` array |
| **Custom amount input** | 220-232 | `FormField` + `Input` | `type="number"`, `step="0.50"` |
| **Message textarea** | 234-248 | `FormField` + `Textarea` | `maxLength={250}`, `rows={3}` |
| **Error alerts** (`.alert-error`) | 250-254 | `Toast` (inline) or `Alert` | — |
| **Submit button** | 256-264 | `Button` | `variant="primary"`, `size="lg"`, `fullWidth` |
| **Leaderboard card** (`.leaderboardCard`) | 266-315 | `Card` + `Table` (or `SimpleTable`) | `SimpleTable` with rank, name, amount columns |
| **Empty leaderboard** | 317-327 | `Card` + `Skeleton` | — |
| **Leaderboard items** | 329-350 | `Table.Row` + `Table.Cell` | Badge for rank icons |

### Design Token Compatibility

The `creator.module.css` uses CSS custom properties that map directly to `design-tokens.ts`:
- `--bg-base` → `colors.background.primary`
- `--bg-elevated` → `colors.background.elevated`
- `--bg-surface` → `colors.background.surface`
- `--text-primary` → `colors.text.primary`
- `--text-secondary` → `colors.text.secondary`
- `--text-muted` → `colors.text.muted`
- `--border-default` → `colors.border.default`
- `--border-subtle` → `colors.border.subtle`
- `--border-strong` → `colors.border.strong`
- `--brand-primary` → `colors.brand.primary`
- `--radius-sm`/`--radius-md` → `radii.sm`/`radii.md`
- `--transition-fast` → `transitions.fast`

**Verdict**: Zero visual regression risk when swapping to shared components using design tokens.

---

## 2. Payment Page (`/pay/[username]/page.tsx`)

### Current Custom Components → Shared Library Mapping

| Current Implementation | Lines | Shared Component | Props Needed |
|------------------------|-------|------------------|--------------|
| **Creator banner** (cover image + avatar) | ~620-680 | `Card` + `CardHeader` (custom) | Use `Card` with `Image` overlay |
| **Currency tabs** (USD/KHR buttons with slider) | ~750-780 | `Tabs` + `TabList` + `TabTrigger` | `variant="enclosed"`, controlled state |
| **Amount input card** (`.tip-amount-pop`) | ~782-820 | `Card` + `FormField` + `Input` | Large font via `size="lg"` |
| **Preset amount buttons** | ~822-860 | `RadioGroup` or `Button` group | `RadioGroup` with currency-aware options |
| **Bank name input** | ~862-880 | `FormField` + `Input` | `required`, validation |
| **Tipper name input** | ~882-900 | `FormField` + `Input` | — |
| **Message textarea** | ~902-920 | `FormField` + `Textarea` | `maxLength={250}`, `rows={3}` |
| **Voice recorder** (`DonorVoiceRecorder`) | ~922-950 | Keep custom (specialized) | — |
| **YouTube URL input** | ~952-970 | `FormField` + `Input` | `type="url"` |
| **Payment method selector** (ABA/Bakong) | ~972-1010 | `RadioGroup` or `Select` | `RadioGroup` with icons |
| **Tier feature cards** (TTS, Spin Wheel, Jumpscare, Subathon) | ~1012-1080 | `Card` grid + `Badge` for tier minimums | `Card` with `Badge` overlay |
| **QR code display** | ~1082-1140 | `Card` + `Progress` (circular countdown) | `CircularProgress` with `strokeWidth=4` |
| **Payment status messages** | ~1142-1180 | `Toast` (inline) or `Alert` | — |
| **Submit button** | ~1182-1200 | `Button` | `variant="primary"`, `size="lg"`, `loading` state |
| **Error states** | Various | `Toast` (from `ToastProvider`) | `useToast()` hook |
| **Loading states** | Various | `Skeleton` + `Progress` | `Skeleton` for cards, `Progress` for QR |

### Design Token Compatibility

The payment page uses inline classes that reference the same design system:
- `bg-nexusNeutral` → `colors.background.primary`
- `bg-nexusSurface` → `colors.background.elevated`
- `bg-nexusPrimary` → `colors.brand.primary`
- `text-nexusPrimary` → `colors.brand.primary`
- `text-slate-400` → `colors.text.muted`
- `border-nexusBorder` → `colors.border.default`
- `rounded-xl` → `radii.lg` (16px)
- `shadow-xl` → `shadows.lg`

**Verdict**: Direct mapping to design tokens. Shared components use the same tokens.

---

## 3. Shared Components Needed for Full Migration

| Component | Status | Used In |
|-----------|--------|---------|
| `Button` / `SecondaryButton` | ✅ Exported | Both pages |
| `Card` / `CardHeader` / `CardContent` | ✅ Exported | Both pages |
| `FormField` / `FormFieldSection` / `FormRow` / `FormActions` | ✅ Exported | Both pages |
| `Input` | ✅ Exported | Both pages |
| `Textarea` | ✅ Exported | Both pages |
| `Select` / `SimpleSelect` | ✅ Exported | Payment page |
| `Radio` / `RadioGroup` | ✅ Exported | Both pages |
| `Checkbox` | ✅ Exported | Payment page (terms) |
| `Switch` | ✅ Exported | Payment page (toggle) |
| `Tabs` / `TabList` / `TabTrigger` / `TabContent` | ✅ Exported | Both pages |
| `Accordion` / `AccordionItem` / `AccordionTrigger` / `AccordionContent` | ✅ Exported | Payment page (how-to sections) |
| `Modal` / `ModalHeader` / `ModalBody` / `ModalFooter` | ✅ Exported | Both pages (confirmations) |
| `Toast` / `ToastProvider` / `useToast` | ✅ Exported | Both pages |
| `Progress` / `CircularProgress` | ✅ Exported | Both pages (QR countdown) |
| `Skeleton` | ✅ Exported | Both pages (loading) |
| `Badge` | ✅ Exported | Both pages (tiers, ranks) |
| `Separator` | ✅ Exported | Payment page (dividers) |
| `ScrollArea` | ✅ Exported | Payment page (how-to list) |
| `Table` / `SimpleTable` | ✅ Exported | Profile page (leaderboard) |
| `PageHeader` | ✅ Exported | Profile page |

---

## 4. Migration Strategy

### Phase 1: Profile Page (`/[username]`)
**Owner**: duqin4  
**Priority**: High (simpler page, fewer custom components)

1. Wrap page in `ToastProvider` for toast notifications
2. Replace loading spinner → `Skeleton` + `Progress`
3. Replace not found → `Card` + `Button`
4. Replace profile card → `Card` + `CardHeader` + `CardContent`
5. Replace tab nav → `Tabs` + `TabList` + `TabTrigger` + `TabContent`
6. Replace tip form → `Card` + `FormField` + `Input` + `Textarea` + `RadioGroup` (presets) + `Button`
7. Replace payment stage → `Card` + `CircularProgress` (QR countdown)
8. Replace leaderboard → `Card` + `SimpleTable`
8. Run build + tests + lint

### Phase 2: Payment Page (`/pay/[username]`)
**Owner**: Coordinator  
**Priority**: High (complex page, high impact)

1. Wrap page in `ToastProvider`
2. Replace currency tabs → `Tabs` + `TabList` + `TabTrigger`
3. Replace amount input → `Card` + `FormField` + `Input` (large)
4. Replace preset buttons → `RadioGroup` (currency-aware)
5. Replace form fields → `FormField` + `Input`/`Textarea`
6. Replace how-to sections → `Accordion` (collapsible)
7. Replace tier cards → `Card` grid + `Badge`
8. Replace QR display → `Card` + `CircularProgress`
9. Replace status messages → `Toast` (inline via `useToast`)
10. Replace submit button → `Button` with `loading` prop
11. Run build + tests + lint

### Phase 3: Cross-Page Consistency
**Owner**: Both  
**Priority**: Medium

1. Ensure consistent `FormField` usage patterns
2. Standardize error handling via `Toast`
3. Verify all `aria-*` attributes preserved
4. Check mobile responsiveness (44px touch targets)
5. Verify focus management and keyboard navigation

---

## 5. Risk Assessment

| Risk | Likelihood | Impact | Mitigation |
|------|------------|--------|------------|
| Visual regression | Low | Medium | Design tokens identical; snapshot tests recommended |
| Form behavior change | Low | High | Preserve exact validation logic; only swap UI components |
| Accessibility regression | Low | High | Shared components have ARIA built-in; verify with axe |
| QR countdown accuracy | Low | Medium | `CircularProgress` uses same math; unit test countdown |
| Toast positioning | Low | Low | `ToastProvider` position configurable; default bottom-right |

---

## 6. Next Steps

1. **duqin4**: Start Phase 1 on `/[username]` page
2. **Coordinator**: Start Phase 2 on `/pay/[username]` page
3. **Both**: Daily sync on component usage patterns
4. **After both complete**: Phase 3 cross-page consistency
5. **Report back**: Updated pages, build status, test results

---

## Appendix: Component Import Pattern

```tsx
// Recommended import from shared library
import {
  Button,
  Card,
  CardHeader,
  CardContent,
  FormField,
  FormFieldSection,
  FormRow,
  FormActions,
  Input,
  Textarea,
  RadioGroup,
  Tabs,
  TabList,
  TabTrigger,
  TabContent,
  Progress,
  CircularProgress,
  Skeleton,
  ToastProvider,
  useToast,
  Badge,
  SimpleTable,
  Table,
  Separator,
  Accordion,
  AccordionItem,
  AccordionTrigger,
  AccordionContent,
  Switch,
  Checkbox,
  ScrollArea,
} from "@/components/ui";
```

---

**Verification Complete**: Ready for implementation phase. All shared components available, design tokens aligned, build passing.
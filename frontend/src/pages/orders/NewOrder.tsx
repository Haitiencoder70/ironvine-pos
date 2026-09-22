import { getIdentity } from '../../lib/browserIdentity';
import { isQueuedMutation } from '../../services/offlineSync';
import { useState, useCallback, useEffect, useRef } from 'react';
import { useNavigate, useBlocker, useSearchParams } from 'react-router-dom';
import { useForm, FormProvider, useFormContext, Controller, type SubmitHandler } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'react-hot-toast';
import {
  UserIcon,
  ListBulletIcon,
  CheckCircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  WifiIcon,
} from '@heroicons/react/24/outline';
import { CheckCircleIcon as CheckCircleSolid } from '@heroicons/react/24/solid';
import { motion, AnimatePresence } from 'framer-motion';
import { clsx } from 'clsx';
import { format } from 'date-fns';
import confetti from 'canvas-confetti';
import { CustomerSearch } from '../../components/customers/CustomerSearch';
import { OrderItemsEditor } from '../../components/orders/OrderItemsEditor';
import { TouchButton } from '../../components/ui/TouchButton';
import { StatusBadge } from '../../components/ui/StatusBadge';
import { useQuery } from '@tanstack/react-query';
import { useCreateOrder } from '../../hooks/useOrders';
import { useCustomer } from '../../hooks/useCustomers';
import { useOfflineStore } from '../../store/offlineStore';
import { usePlanLimits } from '../../hooks/usePlanLimits';
import { usePermissions } from '../../hooks/usePermissions';
import { settingsApi } from '../../services/api';
import type { JSX } from 'react';
import type { Customer, OrderPriority, PrintLocation, PrintMethod } from '../../types';

// ─── Types ──────────────────────────────────────────────────────────────────

export interface OrderItemFormValues {
  productType: string;
  attributes: Record<string, unknown>;
  quantity: number;
  unitPrice: number;
  printMethod: string;
  printLocations: string[];
  description: string;
  // Material tracking
  requiredMaterials: {
    category: string;
    description: string;
    quantity: number;
    unitPrice: number;
    inventoryItemId?: string;
  }[];
  // Rich product-linked configuration (optional — set when using catalog)
  _configured?: import('../../components/orders/ProductOrderConfigurator').ConfiguredOrderItem;
}

export interface NewOrderFormValues {
  customerId: string;
  priority: OrderPriority;
  dueDate: string;
  notes: string;
  designNotes: string;
  shippingAmount: number;
  items: OrderItemFormValues[];
}

// ─── Validation Schema ────────────────────────────────────────────────────────

const orderItemSchema = z.object({
  productType: z.string().min(1, 'Please select a category'),
  attributes: z.record(z.string(), z.any()).optional().default({}),
  quantity: z.number({ invalid_type_error: 'Enter a valid quantity' }).int().positive('Must be at least 1').max(10_000),
  unitPrice: z.number({ invalid_type_error: 'Enter a valid price' }).nonnegative('Price cannot be negative'),
  printMethod: z.string().optional(),
  printLocations: z.array(z.string()).optional().default([]),
  description: z.string().max(500).optional().default(''),
  requiredMaterials: z.array(z.any()).optional().default([]),
});

const newOrderSchema = z.object({
  customerId: z.string().min(1, 'Please select a customer'),
  priority: z.enum(['NORMAL', 'HIGH', 'RUSH'] as const),
  dueDate: z.string().optional(),
  notes: z.string().max(2000).optional(),
  designNotes: z.string().max(2000).optional(),
  shippingAmount: z.number({ invalid_type_error: 'Enter a valid shipping charge' }).nonnegative('Shipping cannot be negative').max(10_000).optional().default(0),
  items: z.array(orderItemSchema).min(1, 'Add at least one item'),
});

// ─── Steps config ─────────────────────────────────────────────────────────────

const STEPS = [
  { id: 1, label: 'Customer', icon: UserIcon },
  { id: 2, label: 'Items', icon: ListBulletIcon },
  { id: 3, label: 'Review', icon: CheckCircleIcon },
] as const;

const PRIORITY_OPTIONS: { value: OrderPriority; label: string; color: string }[] = [
  { value: 'NORMAL', label: 'Normal', color: 'border-white/10 bg-white/[0.06] text-slate-300' },
  { value: 'HIGH', label: 'High', color: 'border-amber-300 bg-amber-50 text-amber-800' },
  { value: 'RUSH', label: '🔥 Rush', color: 'border-red-300 bg-red-50 text-red-800' },
];

const PRODUCT_TYPE_LABELS: Record<string, string> = {
  TSHIRT: 'T-Shirt',
  HOODIE: 'Hoodie',
  POLO: 'Polo',
  TANK_TOP: 'Tank Top',
  LONG_SLEEVE: 'Long Sleeve',
  SWEATSHIRT: 'Sweatshirt',
  HAT: 'Hat',
  BAG: 'Bag',
  OTHER: 'Other',
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmt(n: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n);
}

/**
 * Normalise a print-location string to its Prisma enum value.
 * Products store free-text labels like "Front", "Back", "Left Sleeve" in
 * includedPrintLocations — these must be converted to FRONT / BACK / LEFT_SLEEVE
 * before the backend Zod validator sees them.
 */
const PRINT_LOCATION_MAP: Record<string, PrintLocation> = {
  front: 'FRONT',
  back: 'BACK',
  'left sleeve': 'LEFT_SLEEVE',
  'left_sleeve': 'LEFT_SLEEVE',
  'right sleeve': 'RIGHT_SLEEVE',
  'right_sleeve': 'RIGHT_SLEEVE',
  'full print': 'FULL_PRINT',
  'full_print': 'FULL_PRINT',
  // Catalog uses "Front Left Chest" — map to FRONT as closest match
  'front left chest': 'FRONT',
  'left chest': 'FRONT',
};

function normalisePrintLocation(raw: string): PrintLocation | null {
  // Already a valid enum value — pass through
  const valid: PrintLocation[] = ['FRONT', 'BACK', 'LEFT_SLEEVE', 'RIGHT_SLEEVE', 'FULL_PRINT'];
  if (valid.includes(raw as PrintLocation)) return raw as PrintLocation;
  return PRINT_LOCATION_MAP[raw.toLowerCase().trim()] ?? null;
}

const draftKey = (): string => `new-order-draft:${getIdentity()?.key ?? 'signed-out'}`;

// ─── Step Indicator ───────────────────────────────────────────────────────────

interface StepIndicatorProps {
  currentStep: number;
}

function StepIndicator({ currentStep }: StepIndicatorProps) {
  return (
    <nav aria-label="Order creation steps" className="flex items-center justify-center gap-0">
      {STEPS.map((step, idx) => {
        const isCompleted = step.id < currentStep;
        const isCurrent = step.id === currentStep;
        const Icon = step.icon;

        return (
          <div key={step.id} className="flex items-center">
            <div className="flex flex-col items-center">
              <div
                className={clsx(
                  'h-10 w-10 rounded-full flex items-center justify-center transition-all duration-300',
                  'border-2 font-semibold text-sm',
                  isCompleted && 'bg-[#ff6b00] border-[#ff6b00] text-white',
                  isCurrent && 'bg-white/[0.08] border-[#ff6b00] text-orange-400 shadow-md ring-4 ring-orange-500/20',
                  !isCompleted && !isCurrent && 'bg-white/[0.04] border-white/10 text-slate-500'
                )}
                aria-current={isCurrent ? 'step' : undefined}
              >
                {isCompleted ? (
                  <CheckCircleSolid className="h-5 w-5" />
                ) : (
                  <Icon className="h-4 w-4" />
                )}
              </div>
              <span
                className={clsx(
                  'mt-1.5 text-xs font-medium',
                  isCurrent ? 'text-orange-500' : isCompleted ? 'text-orange-400' : 'text-gray-400'
                )}
              >
                {step.label}
              </span>
            </div>
            {idx < STEPS.length - 1 && (
              <div
                className={clsx(
                  'h-0.5 w-16 sm:w-24 mx-2 mb-5 rounded-full transition-colors duration-500',
                  currentStep > step.id ? 'bg-[#ff6b00]' : 'bg-white/10'
                )}
              />
            )}
          </div>
        );
      })}
    </nav>
  );
}

// ─── Step 1: Customer Selection ───────────────────────────────────────────────

interface Step1Props {
  selectedCustomer: Customer | null;
  onCustomerChange: (c: Customer | null) => void;
  customerError?: string;
}

function Step1Customer({ selectedCustomer, onCustomerChange, customerError }: Step1Props) {
  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-slate-100">Select Customer</h2>
        <p className="text-sm text-slate-500 mt-0.5">
          Search for an existing customer or create a new one.
        </p>
      </div>
      <CustomerSearch
        value={selectedCustomer}
        onChange={onCustomerChange}
        error={customerError}
      />
      {!selectedCustomer && (
        <div className="flex items-start gap-3 p-4 bg-orange-900/20 rounded-xl border border-orange-500/30">
          <UserIcon className="h-5 w-5 text-orange-500 flex-shrink-0 mt-0.5" />
          <p className="text-sm text-orange-300">
            Select a customer before moving to the next step. You can also create a new customer inline.
          </p>
        </div>
      )}
    </div>
  );
}

// ─── Step 2: Order Info + Items ───────────────────────────────────────────────

function Step2Items() {
  const {
    register,
    control,
    watch,
    formState: { errors },
  } = useFormContext<NewOrderFormValues>();

  const priorityValue = watch('priority');
  void priorityValue;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-slate-100">Order Details & Items</h2>
        <p className="text-sm text-slate-500 mt-0.5">
          Set priority, due date, and add all items for this order.
        </p>
      </div>

      {/* Priority selector */}
      <div className="space-y-2">
        <label className="text-sm font-medium text-slate-300">Priority</label>
        <Controller
          name="priority"
          control={control}
          render={({ field }) => (
            <div className="flex gap-2">
              {PRIORITY_OPTIONS.map((opt) => (
                <label
                  key={opt.value}
                  className={clsx(
                    'flex-1 flex items-center justify-center gap-2 min-h-[48px] rounded-xl border-2',
                    'cursor-pointer text-sm font-semibold transition-all duration-150 select-none',
                    field.value === opt.value
                      ? opt.value === 'NORMAL'
                        ? 'border-[#ff6b00] bg-orange-50 text-orange-700 ring-2 ring-orange-200'
                        : opt.value === 'HIGH'
                        ? 'border-amber-400 bg-amber-100 text-amber-800 ring-2 ring-amber-200'
                        : 'border-red-400 bg-red-100 text-red-800 ring-2 ring-red-200'
                      : opt.color
                  )}
                >
                  <input
                    type="radio"
                    className="sr-only"
                    {...field}
                    value={opt.value}
                    checked={field.value === opt.value}
                    onChange={() => field.onChange(opt.value)}
                  />
                  {opt.label}
                </label>
              ))}
            </div>
          )}
        />
      </div>

      {/* Due Date */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="flex flex-col gap-1.5">
          <label className="text-sm font-medium text-slate-300">Due Date</label>
          <input
            id="order-due-date"
            type="date"
            min={new Date().toISOString().split('T')[0]}
            {...register('dueDate')}
            className="w-full min-h-[44px] rounded-xl border border-white/10 bg-white/[0.06] px-4 py-2 text-base text-slate-100 transition-colors focus:outline-none focus:ring-2 focus:ring-orange-500/50 focus:border-transparent hover:border-white/20"
          />
        </div>
      </div>

      {/* Design notes */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="order-notes" className="text-sm font-medium text-slate-300">Order Notes</label>
          <textarea
            id="order-notes"
            rows={3}
            placeholder="Customer instructions, special requests…"
            {...register('notes')}
            className="w-full rounded-xl border border-white/10 bg-white/[0.06] px-4 py-2 text-base text-slate-100 transition-colors placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-orange-500/50 focus:border-transparent hover:border-white/20 resize-none"
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="order-design-notes" className="text-sm font-medium text-slate-300">Design Notes</label>
          <textarea
            id="order-design-notes"
            rows={3}
            placeholder="Design specifications, colors, file references…"
            {...register('designNotes')}
            className="w-full rounded-xl border border-white/10 bg-white/[0.06] px-4 py-2 text-base text-slate-100 transition-colors placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-orange-500/50 focus:border-transparent hover:border-white/20 resize-none"
          />
        </div>
      </div>

      {/* Items */}
      <div className="space-y-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-base font-semibold text-slate-100">Order Items</h3>
          {errors.items?.root && (
            <p className="text-sm text-red-500">{errors.items.root.message}</p>
          )}
        </div>
        
        <OrderItemsEditor />
      </div>
    </div>
  );
}

// ─── Step 3: Review & Submit ──────────────────────────────────────────────────

interface Step3ReviewProps {
  selectedCustomer: Customer | null;
  formValues: NewOrderFormValues;
  taxRate: number;
}

function Step3Review({ selectedCustomer, formValues, taxRate }: Step3ReviewProps) {
  const subtotal = formValues.items.reduce(
    (sum, item) => sum + (item._configured?.lineTotal ?? (item.quantity ?? 0) * (item.unitPrice ?? 0)),
    0
  );
  const { register, formState: { errors } } = useFormContext<NewOrderFormValues>();
  const shippingAmount = Number(formValues.shippingAmount ?? 0);
  const tax = subtotal * taxRate;
  const total = subtotal + tax + shippingAmount;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-slate-100">Review & Submit</h2>
        <p className="text-sm text-slate-500 mt-0.5">
          Confirm all details before creating the order.
        </p>
      </div>

      {/* Customer card */}
      {selectedCustomer && (
        <div className="glass-panel rounded-2xl p-4">
          <p className="text-xs font-semibold text-slate-400 uppercase tracking-wide mb-2">Customer</p>
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-full bg-[#ff6b00] flex items-center justify-center text-white font-bold flex-shrink-0">
              {selectedCustomer.firstName[0]}{selectedCustomer.lastName[0]}
            </div>
            <div>
              <p className="font-semibold text-slate-100">
                {selectedCustomer.firstName} {selectedCustomer.lastName}
              </p>
              <p className="text-sm text-slate-500">
                {[selectedCustomer.company, selectedCustomer.phone, selectedCustomer.email]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Order info */}
      <div className="glass-panel rounded-2xl p-4">
        <p className="text-xs font-semibold text-slate-400 uppercase tracking-wide mb-3">Order Info</p>
        <div className="flex flex-wrap gap-3">
          <StatusBadge status={formValues.priority} size="md" />
          {formValues.dueDate && (
            <span className="inline-flex items-center gap-1.5 text-sm text-slate-400">
              Due: <strong className="text-slate-200">{format(new Date(formValues.dueDate), 'MMM d, yyyy')}</strong>
            </span>
          )}
        </div>
        {formValues.notes && (
          <p className="mt-2 text-sm text-slate-400 italic">{formValues.notes}</p>
        )}
        {formValues.designNotes && (
          <p className="mt-1 text-sm text-slate-400 italic">{formValues.designNotes}</p>
        )}
      </div>

      {/* Items */}
      <div className="space-y-3">
        <p className="text-xs font-semibold text-slate-400 uppercase tracking-wide">
          Items ({formValues.items.length})
        </p>
        {formValues.items.map((item, idx) => {
          const cfg = item._configured;
          const lineTotal = cfg?.lineTotal ?? (item.quantity * item.unitPrice);
          return (
            <div key={idx} className="glass-panel rounded-2xl border border-white/10 p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1">
                  <p className="font-semibold text-slate-100">
                    {cfg ? cfg.productName : (PRODUCT_TYPE_LABELS[item.productType] ?? item.productType)}
                    {cfg?.isCustomItem && <span className="ml-2 text-xs text-slate-500 font-normal">(custom)</span>}
                  </p>
                  {cfg && !cfg.isCustomItem && (
                    <p className="text-sm text-slate-500 mt-0.5">
                      {[cfg.brand, cfg.color].filter(Boolean).join(' · ')}
                      {cfg.sizeBreakdown.length > 0 && (
                        ' · ' + cfg.sizeBreakdown.map((s) => `${s.qty}×${s.size}`).join(', ')
                      )}
                    </p>
                  )}
                  <p className="text-sm text-slate-500 mt-0.5">
                    {cfg ? `${cfg.totalQuantity} units` : `Qty: ${item.quantity}`}
                    {' × '}{fmt(item.unitPrice)}
                    {cfg?.printMethod ? ` · ${cfg.printMethod}` : item.printMethod ? ` · ${item.printMethod.replace(/_/g, ' ')}` : ''}
                  </p>
                  {cfg?.selectedAddOns && cfg.selectedAddOns.length > 0 && (
                    <p className="text-xs text-orange-400 mt-0.5">
                      + {cfg.selectedAddOns.map((a) => a.name).join(', ')}
                    </p>
                  )}
                  {cfg?.isPriceOverridden && (
                    <p className="text-xs text-amber-400 mt-0.5">
                      ⚠ Price overridden from {fmt(cfg.originalTierPrice)}
                    </p>
                  )}
                  {item.description && (
                    <p className="text-xs text-slate-500 italic mt-0.5">{item.description}</p>
                  )}
                </div>
                <p className="font-bold text-slate-100 flex-shrink-0">{fmt(lineTotal)}</p>
              </div>
            </div>
          );
        })}
      </div>

      {/* Totals */}
      <div className="glass-panel rounded-2xl p-4 space-y-2">
        <div className="space-y-1">
          <label className="block text-sm font-medium text-slate-300">Shipping charge</label>
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            {...register('shippingAmount', { valueAsNumber: true })}
            className="w-full min-h-[44px] rounded-xl border border-white/10 bg-white/[0.06] px-3 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-orange-500/50"
            placeholder="0.00"
          />
          {errors.shippingAmount && <p className="text-xs text-red-500">{errors.shippingAmount.message}</p>}
        </div>
        <div className="flex justify-between text-sm text-slate-400">
          <span>Subtotal</span>
          <span>{fmt(subtotal)}</span>
        </div>
        <div className="flex justify-between text-sm text-slate-400">
          <span>Tax ({(taxRate * 100).toFixed(2).replace(/\.00$/, '')}%)</span>
          <span>{fmt(tax)}</span>
        </div>
        {shippingAmount > 0 && (
          <div className="flex justify-between text-sm text-slate-400">
            <span>Shipping</span>
            <span>{fmt(shippingAmount)}</span>
          </div>
        )}
        <div className="border-t border-white/10 pt-2 flex justify-between text-base font-bold text-slate-100">
          <span>Total</span>
          <span>{fmt(total)}</span>
        </div>
      </div>
    </div>
  );
}

// ─── Main NewOrderPage ────────────────────────────────────────────────────────

export function NewOrderPage(): JSX.Element {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const preselectedCustomerId = searchParams.get('customerId') ?? '';
  const [currentStep, setCurrentStep] = useState(1);
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [customerError, setCustomerError] = useState('');
  const createOrder = useCreateOrder();
  const hasSubmittedRef = useRef(false);
  const isOnline = useOfflineStore((s) => s.isOnline);
  const { canCreateOrder, billing } = usePlanLimits();
  const { can } = usePermissions();

  const { data: preselectedCustomerData } = useCustomer(preselectedCustomerId);
  const { data: orgSettings } = useQuery({
    queryKey: ['settings', 'org'],
    queryFn: () => settingsApi.getOrg(),
    staleTime: 5 * 60 * 1000,
  });
  const orgTaxRate = orgSettings?.data?.taxRate ?? 0;

  const methods = useForm<NewOrderFormValues>({
    resolver: zodResolver(newOrderSchema),
    defaultValues: (() => {
      try {
        const saved = localStorage.getItem(draftKey());
        if (saved) {
          const parsed = JSON.parse(saved) as Partial<NewOrderFormValues>;
          return {
            customerId: '',
            priority: 'NORMAL',
            dueDate: '',
            notes: '',
            designNotes: '',
            shippingAmount: 0,
            items: [],
            ...parsed,
          };
        }
      } catch {
        // ignore malformed draft
      }
      return {
        customerId: '',
        priority: 'NORMAL',
        dueDate: '',
        notes: '',
        designNotes: '',
        shippingAmount: 0,
        items: [],
      };
    })(),
    mode: 'onChange',
  });

  const {
    handleSubmit,
    watch,
    setValue,
    trigger,
    reset,
    formState: { isDirty },
  } = methods;

  const formValues = watch();

  // Pre-select customer from URL param (e.g. coming from customer detail page)
  useEffect(() => {
    if (preselectedCustomerData?.data && !selectedCustomer) {
      const customer = preselectedCustomerData.data;
      setSelectedCustomer(customer);
      setValue('customerId', customer.id, { shouldDirty: false });
    }
  }, [preselectedCustomerData, selectedCustomer, setValue]);

  // Auto-save draft to localStorage
  useEffect(() => {
    if (!isDirty) return;
    const timer = setTimeout(() => {
      localStorage.setItem(draftKey(), JSON.stringify(formValues));
    }, 1000);
    return () => clearTimeout(timer);
  }, [formValues, isDirty]);

  // Navigation guard — warn before leaving with unsaved form
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      !hasSubmittedRef.current && isDirty && currentLocation.pathname !== nextLocation.pathname
  );

  useEffect(() => {
    if (blocker.state === 'blocked') {
      const confirmed = window.confirm(
        'You have unsaved changes. Leave anyway? Your draft will be lost.'
      );
      if (confirmed) {
        localStorage.removeItem(draftKey());
        blocker.proceed();
      } else {
        blocker.reset();
      }
    }
  }, [blocker]);

  // Gate: show block screen if order limit is reached
  const limitCheck = canCreateOrder(false);
  if (billing && !limitCheck.allowed) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] px-6 text-center gap-4">
        <div className="text-5xl">🚫</div>
        <h2 className="text-xl font-bold text-slate-100">Order Limit Reached</h2>
        <p className="text-slate-400 max-w-sm">{limitCheck.message}</p>
        <div className="flex gap-3 mt-2">
          <button
            onClick={() => canCreateOrder(true)}
            className="min-h-[44px] px-6 rounded-xl bg-[#ff6b00] text-white text-sm font-semibold hover:bg-[#e55f00]"
          >
            Upgrade Plan
          </button>
          <button
            onClick={() => navigate(-1)}
            className="min-h-[44px] px-6 rounded-xl border border-white/10 text-slate-300 text-sm font-medium hover:bg-white/[0.06]"
          >
            Go Back
          </button>
        </div>
      </div>
    );
  }

  // Sync selected customer id into form
  const handleCustomerChange = useCallback(
    (customer: Customer | null) => {
      setSelectedCustomer(customer);
      setValue('customerId', customer?.id ?? '', { shouldDirty: true });
      if (customer) setCustomerError('');
    },
    [setValue]
  );

  // Step navigation
  const goNext = useCallback(async () => {
    if (currentStep === 1) {
      if (!selectedCustomer) {
        setCustomerError('Please select or create a customer to continue.');
        return;
      }
      setCustomerError('');
      setCurrentStep(2);
      return;
    }

    if (currentStep === 2) {
      const valid = await trigger(['priority', 'dueDate', 'notes', 'designNotes', 'items']);
      if (!valid) return;
      setCurrentStep(3);
    }
  }, [currentStep, selectedCustomer, trigger]);

  const goBack = useCallback(() => {
    if (currentStep > 1) setCurrentStep((s) => s - 1);
  }, [currentStep]);

  // Submit
  const onSubmit: SubmitHandler<NewOrderFormValues> = async (data) => {
    try {
      const payload = {
        customerId: data.customerId,
        priority: data.priority,
        dueDate: data.dueDate ? new Date(data.dueDate).toISOString() : undefined,
        notes: data.notes || undefined,
        designNotes: data.designNotes || undefined,
        shippingAmount: data.shippingAmount || 0,
        items: data.items.map((item) => ({
          productType: item.productType,
          attributes: item.attributes || {},
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          printMethod: (item.printMethod as PrintMethod) || undefined,
          printLocations: item.printLocations
            .map(normalisePrintLocation)
            .filter((l): l is PrintLocation => l !== null),
          description: item.description || undefined,
          requiredMaterials: item.requiredMaterials?.length
            ? item.requiredMaterials.map((m) => ({
                description: m.description,
                quantityRequired: m.quantity,
                quantityUnit: 'units',
                materialCategory: m.category,
                unitCost: m.unitPrice,
                inventoryItemId: m.inventoryItemId,
              }))
            : undefined,
        })),
      };

      const result = await createOrder.mutateAsync(payload);
      hasSubmittedRef.current = true;
      localStorage.removeItem(draftKey());
      reset();

      confetti({
        particleCount: 100,
        spread: 70,
        origin: { y: 0.6 },
        colors: ['#3B82F6', '#10B981', '#F59E0B']
      });

      toast.success(`Order ${result.data.orderNumber} created!`);
      void navigate(`/orders/${result.data.id}`, { replace: true });
    } catch (error) {
      if (isQueuedMutation(error)) {
        hasSubmittedRef.current = true;
        localStorage.removeItem(draftKey());
        reset();
        void navigate('/orders', { replace: true });
      }
      // Error toast is already shown by the API interceptor (validation errors)
      // and by useCreateOrder's onError handler. No duplicate toast needed here.
    }
  };

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div className="p-4 sm:p-6 max-w-3xl mx-auto">
      {/* Header */}
      <div className="mb-6">
        <button
          type="button"
          onClick={() => navigate('/orders')}
          className="flex items-center gap-1 text-sm text-slate-500 hover:text-slate-300 transition-colors min-h-[44px] -ml-2 px-2 rounded-xl hover:bg-white/[0.06] mb-2"
        >
          <ChevronLeftIcon className="h-4 w-4" />
          Back to Orders
        </button>
        <h1 className="text-2xl font-bold text-slate-100">New Order</h1>
        {!isOnline && (
          <div className="mt-2 flex items-center gap-2 text-amber-300 bg-amber-900/20 border border-amber-500/30 rounded-xl px-3 py-2">
            <WifiIcon className="h-4 w-4 flex-shrink-0" />
            <p className="text-sm">You're offline — order will be queued and synced when reconnected.</p>
          </div>
        )}
      </div>

      {/* Step indicator */}
      <div className="mb-8">
        <StepIndicator currentStep={currentStep} />
      </div>

      {/* Step Content */}
      <FormProvider {...methods}>
        <div>
          <AnimatePresence mode="wait">
            <motion.div
              key={currentStep}
              initial={{ opacity: 0, x: 24 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -24 }}
              transition={{ duration: 0.2, ease: 'easeInOut' }}
            >
              {currentStep === 1 && (
                <Step1Customer
                  selectedCustomer={selectedCustomer}
                  onCustomerChange={handleCustomerChange}
                  customerError={customerError}
                />
              )}
              {currentStep === 2 && <Step2Items />}
              {currentStep === 3 && (
                <Step3Review selectedCustomer={selectedCustomer} formValues={formValues} taxRate={orgTaxRate} />
              )}
            </motion.div>
          </AnimatePresence>

          {/* Navigation buttons */}
          <div className="mt-8 flex items-center justify-between gap-4 border-t border-white/[0.06] pt-6">
            <TouchButton
              id="new-order-back"
              type="button"
              variant="secondary"
              size="md"
              icon={<ChevronLeftIcon className="h-5 w-5" />}
              onClick={currentStep === 1 ? () => navigate('/orders') : goBack}
              disabled={createOrder.isPending}
            >
              {currentStep === 1 ? 'Cancel' : 'Back'}
            </TouchButton>

            {currentStep < 3 ? (
              <TouchButton
                id="new-order-next"
                type="button"
                variant="primary"
                size="md"
                onClick={goNext}
                disabled={currentStep === 1 && !selectedCustomer}
              >
                Next
                <ChevronRightIcon className="h-5 w-5 ml-1" />
              </TouchButton>
            ) : (
              <TouchButton
                id="new-order-submit"
                type="button"
                variant="success"
                size="lg"
                loading={createOrder.isPending}
                disabled={createOrder.isPending || !can('orders:create')}
                icon={<CheckCircleIcon className="h-5 w-5" />}
                onClick={handleSubmit(onSubmit)}
              >
                {createOrder.isPending ? 'Creating Order…' : 'Create Order'}
              </TouchButton>
            )}
          </div>
        </div>
      </FormProvider>

      {/* Unsaved changes indicator */}
      {isDirty && (
        <p className="mt-4 text-center text-xs text-slate-500">
          Draft auto-saved
        </p>
      )}
    </div>
  );
}

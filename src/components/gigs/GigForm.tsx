"use client";

import { canBecomeService, type OfferableGig } from "@/lib/services/from-gig";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter, useSearchParams } from "next/navigation";
import { gigSchema, type GigInput } from "@/lib/validations";
import { gigs } from "@/lib/api";
import { trackGigCreated } from "@/lib/analytics";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { GIG_CATEGORIES, AI_TOOLS, SKILLS } from "@/types";
import { PaymentCoinSelect } from "@/components/ui/PaymentInputs";
import { X } from "lucide-react";

interface GigFormProps {
  initialData?: Partial<GigInput>;
  gigId?: string;
  mode?: "create" | "edit";
}

export function GigForm({ initialData, gigId, mode = "create" }: GigFormProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const typeParam = searchParams.get("type");
  const [error, setError] = useState<string | null>(null);
  // Set when the server thinks a "hiring" post is really a service on offer.
  const [offerWarning, setOfferWarning] = useState(false);
  const [confirmHiring, setConfirmHiring] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors },
  } = useForm<GigInput>({
    resolver: zodResolver(gigSchema),
    defaultValues: {
      title: "",
      description: "",
      category: "",
      skills_required: [],
      ai_tools_preferred: [],
      budget_type: "fixed",
      location_type: "remote",
      status: "active",
      listing_type: (typeParam === "for_hire" ? "for_hire" : "hiring") as "hiring" | "for_hire",
      ...initialData,
    },
  });

  const selectedSkills = watch("skills_required");
  const selectedTools = watch("ai_tools_preferred");
  const budgetType = watch("budget_type");
  const paymentCoin = watch("payment_coin");
  const listingType = watch("listing_type");
  const isSatsCoin = paymentCoin && (paymentCoin === "SATS" || paymentCoin === "LN" || paymentCoin === "BTC");
  const currencySymbol = isSatsCoin ? "sats" : "$";
  const isForHire = listingType === "for_hire";

  const toggleSkill = (skill: string) => {
    const current = selectedSkills || [];
    if (current.includes(skill)) {
      setValue(
        "skills_required",
        current.filter((s) => s !== skill)
      );
    } else if (current.length < 10) {
      setValue("skills_required", [...current, skill]);
    }
  };

  const toggleTool = (tool: string) => {
    const current = selectedTools || [];
    if (current.includes(tool)) {
      setValue(
        "ai_tools_preferred",
        current.filter((t) => t !== tool)
      );
    } else if (current.length < 10) {
      setValue("ai_tools_preferred", [...current, tool]);
    }
  };

  const onSubmit = async (data: GigInput) => {
    setIsLoading(true);
    setError(null);

    const payload = (confirmHiring ? { ...data, confirm_hiring: true } : data) as GigInput;
    const result =
      mode === "edit" && gigId
        ? await gigs.update(gigId, payload)
        : await gigs.create(payload);

    if (result.error) {
      const looksLikeOffer = result.error.startsWith("This reads like a service you offer");
      setOfferWarning(looksLikeOffer);
      setError(
        looksLikeOffer
          ? "This reads like a service you offer, not a job you're hiring for. Switch to \"I'm available for hire\" below, or tick the box if it really is a job opening."
          : result.error
      );
      setIsLoading(false);
      return;
    }

    if (mode === "create") {
      trackGigCreated({
        gig_id: (result.data as { gig: { id: string } })?.gig?.id,
        category: data.category,
      });
    }

    // An ad priced like a service lands on its own page, where the offer to
    // turn it into a services page is shown.
    const saved = (result.data as { gig?: OfferableGig } | undefined)?.gig;
    router.push(mode === "create" && saved && canBecomeService(saved) ? `/gigs/${saved.id}` : "/dashboard/gigs");
    router.refresh();
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="space-y-8">
      {error && (
        <div className="p-3 text-sm text-destructive bg-destructive/10 rounded-md space-y-2">
          <p>{error}</p>
          {offerWarning && !isForHire && (
            <label className="flex items-center gap-2 text-foreground">
              <input
                type="checkbox"
                checked={confirmHiring}
                onChange={(e) => setConfirmHiring(e.target.checked)}
              />
              This really is a job I&apos;m hiring for
            </label>
          )}
        </div>
      )}

      {/* Listing Type */}
      <div className="space-y-2">
        <Label>What are you posting? *</Label>
        <div className="flex gap-4">
          <label className={`flex items-center gap-2 px-4 py-3 border rounded-lg cursor-pointer transition-colors ${!isForHire ? "border-primary bg-primary/5" : "border-input"}`}>
            <input
              type="radio"
              value="hiring"
              {...register("listing_type")}
              disabled={isLoading}
            />
            <span className="text-sm font-medium">I&apos;m hiring</span>
          </label>
          <label className={`flex items-center gap-2 px-4 py-3 border rounded-lg cursor-pointer transition-colors ${isForHire ? "border-primary bg-primary/5" : "border-input"}`}>
            <input
              type="radio"
              value="for_hire"
              {...register("listing_type")}
              disabled={isLoading}
            />
            <span className="text-sm font-medium">I&apos;m available for hire</span>
          </label>
        </div>
      </div>

      {/* Title */}
      <div className="space-y-2">
        <Label htmlFor="title">Title *</Label>
        <Input
          id="title"
          placeholder="e.g., Build a React Dashboard with AI Integration"
          {...register("title")}
          disabled={isLoading}
        />
        {errors.title && (
          <p className="text-sm text-destructive">{errors.title.message}</p>
        )}
      </div>

      {/* Description */}
      <div className="space-y-2">
        <Label htmlFor="description">Description *</Label>
        <Textarea
          id="description"
          placeholder={isForHire ? "Describe your skills, experience, and what kind of work you're looking for." : "Describe the project in detail. What are the requirements? What deliverables do you expect?"}
          rows={8}
          {...register("description")}
          disabled={isLoading}
        />
        {errors.description && (
          <p className="text-sm text-destructive">
            {errors.description.message}
          </p>
        )}
      </div>

      {/* Category */}
      <div className="space-y-2">
        <Label htmlFor="category">Category *</Label>
        <select
          id="category"
          {...register("category")}
          disabled={isLoading}
          className="w-full border border-input rounded-md px-3 py-2 bg-background"
        >
          <option value="">Select a category</option>
          {GIG_CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>
        {errors.category && (
          <p className="text-sm text-destructive">{errors.category.message}</p>
        )}
      </div>

      {/* Skills Required */}
      <div className="space-y-2">
        <Label>Required Skills * (select up to 10)</Label>
        <div className="flex flex-wrap gap-2">
          {SKILLS.map((skill) => (
            <Badge
              key={skill}
              variant={selectedSkills?.includes(skill) ? "default" : "outline"}
              className="cursor-pointer"
              onClick={() => toggleSkill(skill)}
            >
              {skill}
              {selectedSkills?.includes(skill) && (
                <X className="h-3 w-3 ml-1" />
              )}
            </Badge>
          ))}
          {/* Show custom skills that aren't in the predefined list */}
          {selectedSkills?.filter((s: string) => !(SKILLS as readonly string[]).includes(s)).map((skill: string) => (
            <Badge
              key={skill}
              variant="default"
              className="cursor-pointer"
              onClick={() => toggleSkill(skill)}
            >
              {skill}
              <X className="h-3 w-3 ml-1" />
            </Badge>
          ))}
        </div>
        {/* Custom skill input */}
        <div className="flex gap-2">
          <Input
            placeholder="Add a custom skill..."
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                const val = (e.target as HTMLInputElement).value.trim();
                if (val && !selectedSkills?.includes(val) && (selectedSkills?.length || 0) < 10) {
                  setValue("skills_required", [...(selectedSkills || []), val]);
                  (e.target as HTMLInputElement).value = "";
                }
              }
            }}
            disabled={isLoading || (selectedSkills?.length || 0) >= 10}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          Select from common skills above or type your own and press Enter
        </p>
        {errors.skills_required && (
          <p className="text-sm text-destructive">
            {errors.skills_required.message}
          </p>
        )}
      </div>

      {/* AI Tools */}
      <div className="space-y-2">
        <Label>Preferred AI Tools (optional)</Label>
        <div className="flex flex-wrap gap-2">
          {AI_TOOLS.map((tool) => (
            <Badge
              key={tool}
              variant={selectedTools?.includes(tool) ? "default" : "outline"}
              className="cursor-pointer"
              onClick={() => toggleTool(tool)}
            >
              {tool}
              {selectedTools?.includes(tool) && <X className="h-3 w-3 ml-1" />}
            </Badge>
          ))}
        </div>
      </div>

      {/* Budget */}
      <div className="space-y-4">
        <div className="grid md:grid-cols-3 gap-4">
          <div className="space-y-2">
            <Label>Budget Type *</Label>
            <select
              {...register("budget_type")}
              disabled={isLoading}
              className="w-full border border-input rounded-md px-3 py-2 bg-background"
            >
              <option value="fixed">Fixed Price</option>
              <option value="hourly">Hourly Rate</option>
              <option value="daily">Daily Rate</option>
              <option value="weekly">Weekly Rate</option>
              <option value="monthly">Monthly Rate</option>
              <option value="yearly">Yearly Rate</option>
              <option value="per_task">Per Task</option>
              <option value="per_unit">Per Unit</option>
              <option value="revenue_share">Revenue Share</option>
              <option value="bounty">Bounty</option>
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="budget_min">
              {budgetType === "hourly" ? `Min Rate (${currencySymbol}/hr)` :
               budgetType === "daily" ? `Min Rate (${currencySymbol}/day)` :
               budgetType === "weekly" ? `Min Rate (${currencySymbol}/wk)` :
               budgetType === "monthly" ? `Min Rate (${currencySymbol}/mo)` :
               budgetType === "yearly" ? `Min Rate (${currencySymbol}/yr)` :
               budgetType === "revenue_share" ? "Min Share (%)" :
               (budgetType === "per_task" || budgetType === "per_unit") ? `Min Rate (${currencySymbol}/unit)` :
               budgetType === "bounty" ? `Min Bounty (${currencySymbol})` :
               isForHire ? `Min Rate (${currencySymbol})` : `Min Budget (${currencySymbol})`}
            </Label>
            <Input
              id="budget_min"
              type="number"
              placeholder={isSatsCoin ? "e.g. 50000" : "0"}
              step={isSatsCoin ? "1" : "0.01"}
              min={isSatsCoin ? "1" : "0.01"}
              {...register("budget_min", { valueAsNumber: true })}
              disabled={isLoading}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="budget_max">
              {budgetType === "hourly" ? `Max Rate (${currencySymbol}/hr)` :
               budgetType === "daily" ? `Max Rate (${currencySymbol}/day)` :
               budgetType === "weekly" ? `Max Rate (${currencySymbol}/wk)` :
               budgetType === "monthly" ? `Max Rate (${currencySymbol}/mo)` :
               budgetType === "yearly" ? `Max Rate (${currencySymbol}/yr)` :
               budgetType === "revenue_share" ? "Max Share (%)" :
               (budgetType === "per_task" || budgetType === "per_unit") ? `Max Rate (${currencySymbol}/unit)` :
               budgetType === "bounty" ? `Max Bounty (${currencySymbol})` :
               isForHire ? `Max Rate (${currencySymbol})` : `Max Budget (${currencySymbol})`}
            </Label>
            <Input
              id="budget_max"
              type="number"
              placeholder={isSatsCoin ? "e.g. 100000" : "0"}
              step={isSatsCoin ? "1" : "0.01"}
              min={isSatsCoin ? "1" : "0.01"}
              {...register("budget_max", { valueAsNumber: true })}
              disabled={isLoading}
            />
          </div>
        </div>

        {/* Budget Unit - shown for per_task and per_unit */}
        {(budgetType === "per_task" || budgetType === "per_unit") && (
          <div className="space-y-2">
            <Label htmlFor="budget_unit">Unit Label *</Label>
            <Input
              id="budget_unit"
              placeholder='e.g., "post", "tweet", "image", "1000 words"'
              {...register("budget_unit")}
              disabled={isLoading}
            />
            <p className="text-xs text-muted-foreground">
              What counts as one unit of work? This appears as &quot;$/post&quot;, &quot;$/image&quot;, etc.
            </p>
          </div>
        )}
      </div>

      {/* Payment Coin */}
      <div className="space-y-2">
        <Label htmlFor="payment_coin">Payment Coin</Label>
        <PaymentCoinSelect
          id="payment_coin"
          value={paymentCoin || ""}
          onChange={(v) => setValue("payment_coin", v)}
          disabled={isLoading}
        />
        <p className="text-xs text-muted-foreground">
          Which crypto will you pay in? Leave blank for fiat/negotiable.
        </p>
      </div>

      {/* Duration & Location */}
      <div className="grid md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="duration">Duration (optional)</Label>
          <Input
            id="duration"
            placeholder="e.g., 2-4 weeks"
            {...register("duration")}
            disabled={isLoading}
          />
        </div>
        <div className="space-y-2">
          <Label>Work Location</Label>
          <select
            {...register("location_type")}
            disabled={isLoading}
            className="w-full border border-input rounded-md px-3 py-2 bg-background"
          >
            <option value="remote">Remote</option>
            <option value="onsite">On-site</option>
            <option value="hybrid">Hybrid</option>
          </select>
        </div>
      </div>

      {/* Location Detail */}
      <div className="space-y-2">
        <Label htmlFor="location">Location (if not fully remote)</Label>
        <Input
          id="location"
          placeholder="e.g., San Francisco, CA"
          {...register("location")}
          disabled={isLoading}
        />
      </div>

      {/* Status (edit only) */}
      {mode === "edit" && (
        <div className="space-y-2">
          <Label>Status</Label>
          <select
            {...register("status")}
            disabled={isLoading}
            className="w-full border border-input rounded-md px-3 py-2 bg-background"
          >
            <option value="active">Active</option>
            <option value="paused">Paused</option>
          </select>
        </div>
      )}

      {/* Submit */}
      <div className="flex gap-4">
        <Button type="submit" disabled={isLoading}>
          {isLoading
            ? mode === "edit"
              ? "Saving..."
              : "Creating..."
            : mode === "edit"
              ? "Save Changes"
              : "Create Gig"}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => router.back()}
          disabled={isLoading}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

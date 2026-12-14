import { type VariantProps, tv } from 'tailwind-variants';

// Touchline overrides (design-system.md, Buttons): 44 px targets, no shadow,
// the global :focus-visible outline, and `aria-disabled` that stays focusable.
export const buttonVariants = tv({
	base: "inline-flex shrink-0 items-center justify-center gap-2 rounded-control font-semibold whitespace-nowrap select-none transition-colors duration-(--lb-dur-1) ease-lb disabled:text-lb-faint aria-disabled:cursor-not-allowed [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
	variants: {
		variant: {
			primary:
				'bg-primary text-primary-foreground hover:bg-lb-signal-hover active:bg-lb-signal-press aria-disabled:not-aria-busy:bg-lb-raised aria-disabled:not-aria-busy:text-lb-faint aria-busy:hover:bg-primary',
			secondary:
				'border border-lb-edge bg-lb-raised text-lb-ink hover:bg-[color-mix(in_oklch,var(--lb-raised),var(--lb-ink)_6%)] aria-disabled:text-lb-faint',
			quiet: 'text-lb-ink hover:bg-lb-raised aria-disabled:text-lb-faint',
			danger:
				'border border-lb-danger text-lb-danger hover:bg-[color-mix(in_oklch,var(--lb-surface),var(--lb-state-danger)_12%)] aria-disabled:border-lb-rule aria-disabled:text-lb-faint',
			// Only inside a confirm dialog: the one filled danger button.
			dangerFilled:
				'bg-lb-danger text-lb-danger-ink hover:bg-[color-mix(in_oklch,var(--lb-state-danger),white_12%)]',
			link: 'h-auto px-0 text-lb-signal underline underline-offset-4 hover:text-lb-signal-hover'
		},
		size: {
			default: 'h-11 px-4 text-base',
			sm: 'h-9 px-3 text-sm',
			icon: 'size-11',
			decision: 'h-12 min-w-40 px-5 text-base font-bold'
		}
	},
	defaultVariants: {
		variant: 'secondary',
		size: 'default'
	}
});

export type ButtonVariant = VariantProps<typeof buttonVariants>['variant'];
export type ButtonSize = VariantProps<typeof buttonVariants>['size'];

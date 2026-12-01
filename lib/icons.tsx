import { type SVGProps, useId } from "react";

import {
  gradientVector,
  markGradient,
  platedMark,
  rectAttributes,
} from "@/lib/brand/mark";
import { cn } from "@/lib/utils";

export {
  AlignCenter as AlignCenterIcon,
  AlignJustify as AlignJustifyIcon,
  AlignLeft as AlignLeftIcon,
  AlignRight as AlignRightIcon,
  AppWindow as AppWindowIcon,
  ArchiveRestore as ArchiveRestoreIcon,
  ArrowDown as ArrowDownIcon,
  ArrowLeft as ArrowLeftIcon,
  ArrowRightLeft as ArrowRightLeftIcon,
  ArrowUp as ArrowUpIcon,
  Ban as BanIcon,
  Baseline as BaselineIcon,
  Bold as BoldIcon,
  Brain as BrainIcon,
  CaseSensitive as CaseSensitiveIcon,
  ChartPie as ChartPieIcon,
  Check as CheckIcon,
  ChevronDown as ChevronDownIcon,
  ChevronLeft as ChevronLeftIcon,
  ChevronRight as ChevronRightIcon,
  ChevronsDownUp as ChevronsDownUpIcon,
  CircleAlert as CircleAlertIcon,
  CircleDot as CircleDotIcon,
  Clock as ClockIcon,
  CloudOff as CloudOffIcon,
  CloudUpload as CloudUploadIcon,
  Code as Code2Icon,
  Columns3 as Columns3Icon,
  Copy as CopyIcon,
  CopyPlus as CopyPlusIcon,
  CornerDownLeft as CornerDownLeftIcon,
  Database as DatabaseIcon,
  Ellipsis as MoreHorizontalIcon,
  Eraser as EraserIcon,
  ExternalLink as ExternalLinkIcon,
  Eye as EyeIcon,
  FileDown as FileDownIcon,
  FileInput as ImportIcon,
  FilePlus as FilePlusIcon,
  FileText as FileTextIcon,
  Filter as FilterIcon,
  FlaskConical as FlaskConicalIcon,
  Folder as FolderIcon,
  FolderInput as FolderInputIcon,
  FolderOpen as FolderOpenIcon,
  FolderPlus as FolderPlusIcon,
  Globe as GlobeIcon,
  GripVertical as GripVerticalIcon,
  Heading as HeadingIcon,
  Heading1 as HeadingOneIcon,
  Heading2 as HeadingTwoIcon,
  Heading3 as HeadingThreeIcon,
  Heading4 as HeadingFourIcon,
  Heading5 as HeadingFiveIcon,
  Heading6 as HeadingSixIcon,
  Highlighter as HighlighterIcon,
  History as HistoryIcon,
  ImageOff as ImageOffIcon,
  ImagePlus as ImagePlusIcon,
  Info as InfoIcon,
  Italic as ItalicIcon,
  LetterText as LetterTextIcon,
  Library as LibraryIcon,
  Link as LinkIcon,
  List as ListIcon,
  ListIndentDecrease as IndentDecreaseIcon,
  ListIndentIncrease as IndentIncreaseIcon,
  ListOrdered as ListOrderedIcon,
  ListTodo as ListTodoIcon,
  Lock as LockIcon,
  Menu as MenuIcon,
  MessageSquare as MessageSquareIcon,
  MessageSquarePlus as MessageSquarePlusIcon,
  Minus as MinusIcon,
  Monitor as MonitorIcon,
  MonitorDown as InstallAppIcon,
  MonitorPlay as MediaEmbedIcon,
  MoonStar as MoonStarIcon,
  Network as NetworkIcon,
  Paintbrush as PaintbrushIcon,
  PanelLeft as PanelLeftIcon,
  PanelLeftClose as PanelLeftCloseIcon,
  Pencil as PencilIcon,
  Pilcrow as PilcrowIcon,
  PilcrowLeft as PilcrowLeftIcon,
  PilcrowRight as PilcrowRightIcon,
  Pin as PinIcon,
  PinOff as PinOffIcon,
  Plus as PlusIcon,
  Printer as PrinterIcon,
  Redo2 as Redo2Icon,
  RefreshCw as RefreshCwIcon,
  RemoveFormatting as RemoveFormattingIcon,
  Repeat2 as RepeatIcon,
  Rows3 as Rows3Icon,
  Search as SearchIcon,
  SeparatorHorizontal as DividerIcon,
  Share as ShareIcon,
  SlidersHorizontal as SlidersHorizontalIcon,
  Square as SquareIcon,
  SquareArrowOutUpRight as OpenInNewTabIcon,
  SquareCheck as SquareCheckIcon,
  SquareCode as CodeBlockIcon,
  Strikethrough as StrikeIcon,
  Subscript as SubscriptIcon,
  Sun as SunIcon,
  Superscript as SuperscriptIcon,
  Table as TableIcon,
  TableCellsMerge as TableCellsMergeIcon,
  Tag as TagIcon,
  TextQuote as BlockquoteIcon,
  Trash2 as TrashIcon,
  TriangleAlert as TriangleAlertIcon,
  Type as TypeIcon,
  Underline as UnderlineIcon,
  Undo2 as Undo2Icon,
  Users as UsersIcon,
  WholeWord as WholeWordIcon,
  Workflow as MermaidIcon,
  X as CloseIcon,
} from "lucide-react";

type IconProps = SVGProps<SVGSVGElement>;

const BRAND_ICON_CLASS = "size-3.5 shrink-0";

export function DiscordIcon({ className, ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      focusable="false"
      className={cn(BRAND_ICON_CLASS, className)}
      {...props}
    >
      <path
        fill="currentColor"
        d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 0-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 0-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"
      />
    </svg>
  );
}

export function GithubIcon({ className, ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      focusable="false"
      className={cn(BRAND_ICON_CLASS, className)}
      {...props}
    >
      <path
        fill="currentColor"
        d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"
      />
    </svg>
  );
}

// Pure calls, so bundles that don't use the mark drop it with the module.
const TINYDOCY_MARK = /* @__PURE__ */ platedMark("rounded");
const TINYDOCY_MARK_GRADIENT = /* @__PURE__ */ markGradient(TINYDOCY_MARK);

/**
 * The TinyDocy mark for in-app use (Settings › About, site pages), drawn
 * from `lib/brand/mark.ts` like every other icon. Decorative by default;
 * pass `aria-label` and `role="img"` where it stands alone.
 */
export function TinyDocyMark({ className, ...props }: IconProps) {
  const gradientId = `${useId()}-plate`;
  const canvas = TINYDOCY_MARK.canvas;
  return (
    <svg
      viewBox={`0 0 ${canvas} ${canvas}`}
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      focusable="false"
      className={cn("size-6 shrink-0", className)}
      {...props}
    >
      {TINYDOCY_MARK_GRADIENT && (
        <defs>
          <linearGradient
            id={gradientId}
            {...gradientVector(TINYDOCY_MARK_GRADIENT.angle)}
          >
            <stop offset="0" stopColor={TINYDOCY_MARK_GRADIENT.from} />
            <stop offset="1" stopColor={TINYDOCY_MARK_GRADIENT.to} />
          </linearGradient>
        </defs>
      )}
      {TINYDOCY_MARK.layers.map((layer, index) => (
        <rect
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed drawing.
          key={index}
          {...rectAttributes(layer, gradientId)}
        />
      ))}
    </svg>
  );
}

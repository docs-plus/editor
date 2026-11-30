import { PointerSensor, type PointerSensorProps } from "@dnd-kit/core";

/**
 * A finger's activation (phones and tablets §5.4, M22): a 250 ms press
 * within 5 px, so a swipe scrolls instead of dragging.
 */
export const TOUCH_PRESS = { delay: 250, tolerance: 5 } as const;

let sensor: typeof PointerSensor | null = null;

/**
 * dnd-kit's `PointerSensor` with the activation constraint chosen per
 * gesture (touch organise, M22): a finger (`pointerType === "touch"`)
 * gets {@link TOUCH_PRESS}, a mouse, pen or trackpad keeps the options'
 * constraint (a distance). One sensor, so one gesture never starts two
 * drags, and no `TouchSensor`, whose window `touchmove` listener is not
 * passive and would make every phone scroll wait on the main thread. The
 * drag handles carry `touch-action: none`, so a press-and-move never
 * turns into a scroll. Built on first use, so a build that never calls
 * it carries none of it.
 */
export function pressToDragSensor(): typeof PointerSensor {
  sensor ??= class PressToDragSensor extends PointerSensor {
    constructor(props: PointerSensorProps) {
      const event = props.event as PointerEvent;
      super(
        event.pointerType === "touch"
          ? {
              ...props,
              options: { ...props.options, activationConstraint: TOUCH_PRESS },
            }
          : props,
      );
    }
  };
  return sensor;
}

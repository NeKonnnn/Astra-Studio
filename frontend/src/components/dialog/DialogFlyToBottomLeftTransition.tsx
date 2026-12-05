import React from 'react';
import { Transition } from 'react-transition-group';
import type { TransitionProps } from '@mui/material/transitions';
import useForkRef from '@mui/utils/useForkRef';
import getReactElementRef from '@mui/utils/getReactElementRef';
import {
  MODAL_FLY_CENTER_TRANSFORM,
  MODAL_FLY_CORNER_TRANSFORM,
  MODAL_FLY_DURATION_MS,
  MODAL_FLY_EASE_ENTER,
  MODAL_FLY_EASE_EXIT,
  MODAL_FLY_EXIT_TRANSFORM,
  buildModalFlyTransformOrigin,
  getModalFlyCornerTransformOrigin,
  modalFlyOpacityDurationMs,
} from '../../constants/modalAnimations';
import { getModalFlyOriginPoint, type ModalFlyOriginPoint } from '../../utils/modalFlyOrigin';

/** @deprecated Используйте MODAL_FLY_DURATION_MS из constants/modalAnimations. */
export const DIALOG_FLY_TO_CORNER_MS = MODAL_FLY_DURATION_MS;

type FlyAnchor = {
  /** Стартовый/финальный схлопнутый transform. */
  fromTransform: string;
  /** Точка роста/сжатия — центр кнопки в координатах viewport. */
  transformOrigin: string;
  origin: ModalFlyOriginPoint | null;
};

function reflow(node: HTMLElement) {
  // eslint-disable-next-line @typescript-eslint/no-unused-expressions
  node.scrollTop;
}

function durationFor(
  timeout: TransitionProps['timeout'],
  mode: 'enter' | 'exit',
  style?: React.CSSProperties,
): number {
  if (style?.transitionDuration != null) {
    const raw = String(style.transitionDuration);
    if (raw.endsWith('ms')) return Number.parseFloat(raw);
    if (raw.endsWith('s')) return Number.parseFloat(raw) * 1000;
  }
  if (typeof timeout === 'number') return timeout;
  if (timeout && typeof timeout === 'object') {
    return timeout[mode] ?? MODAL_FLY_DURATION_MS;
  }
  return MODAL_FLY_DURATION_MS;
}

/**
 * Якорь у кнопки: scale вокруг transform-origin в точке клика.
 * Dialog-container на весь viewport → px кнопки совпадают с origin контейнера.
 */
function resolveFlyAnchor(): FlyAnchor {
  const origin = getModalFlyOriginPoint();
  if (!origin) {
    return {
      fromTransform: MODAL_FLY_CORNER_TRANSFORM,
      transformOrigin: getModalFlyCornerTransformOrigin(),
      origin: null,
    };
  }
  return {
    fromTransform: MODAL_FLY_EXIT_TRANSFORM,
    transformOrigin: buildModalFlyTransformOrigin(origin),
    origin,
  };
}

/**
 * Анимация MUI Dialog в стиле Qwen Studio:
 * окно растёт прямо от кнопки к центру и сжимается обратно к кнопке.
 */
const DialogFlyToBottomLeftTransition = React.forwardRef(function DialogFlyToBottomLeftTransition(
  props: TransitionProps & { children: React.ReactElement },
  ref: React.Ref<unknown>,
) {
  const {
    appear = true,
    children,
    easing,
    in: inProp,
    onEnter,
    onEntered,
    onEntering,
    onExit,
    onExited,
    onExiting,
    style,
    timeout = MODAL_FLY_DURATION_MS,
    addEndListener,
    ...other
  } = props;

  const nodeRef = React.useRef<HTMLElement | null>(null);
  const handleRef = useForkRef(nodeRef, getReactElementRef(children), ref);

  const lockedAnchorRef = React.useRef<FlyAnchor | null>(null);
  const wasInRef = React.useRef(false);
  const isIn = Boolean(inProp);
  if (isIn && !wasInRef.current) {
    lockedAnchorRef.current = resolveFlyAnchor();
  }
  wasInRef.current = isIn;

  const anchor = lockedAnchorRef.current ?? resolveFlyAnchor();
  const { fromTransform, transformOrigin } = anchor;

  const styles: Record<string, React.CSSProperties> = {
    entering: {
      transform: MODAL_FLY_CENTER_TRANSFORM,
      opacity: 1,
    },
    entered: {
      transform: MODAL_FLY_CENTER_TRANSFORM,
      opacity: 1,
    },
    exiting: {
      transform: fromTransform,
      opacity: 0,
    },
    exited: {
      transform: fromTransform,
      opacity: 0,
    },
  };

  const hiddenStyles: React.CSSProperties = {
    transform: fromTransform,
    opacity: 0,
    visibility: 'hidden',
  };

  const withEnterNode = (
    callback?: (node: HTMLElement, isAppearing: boolean) => void,
  ) => {
    return (maybeIsAppearing?: boolean) => {
      if (!callback) return;
      const node = nodeRef.current;
      if (!node) return;
      callback(node, Boolean(maybeIsAppearing));
    };
  };

  const withExitNode = (callback?: (node: HTMLElement) => void) => {
    return () => {
      if (!callback) return;
      const node = nodeRef.current;
      if (!node) return;
      callback(node);
    };
  };

  const handleEnter = withEnterNode((node, isAppearing) => {
    // Стартовый scale+origin уже в React-стилях `exited` (кадр у кнопки).
    // Здесь только включаем transition — как в рабочем «вылете из угла».
    node.style.transformOrigin = transformOrigin;
    reflow(node);
    const ms = durationFor(timeout, 'enter', style);
    const ease =
      (typeof easing === 'object' ? easing.enter : easing) || MODAL_FLY_EASE_ENTER;
    node.style.transition = [
      `transform ${ms}ms ${ease}`,
      `opacity ${modalFlyOpacityDurationMs(ms)}ms ease`,
    ].join(', ');
    onEnter?.(node, isAppearing);
  });

  const handleExit = withExitNode((node) => {
    const next = resolveFlyAnchor();
    lockedAnchorRef.current = next;
    node.style.transformOrigin = next.transformOrigin;

    const ms = durationFor(timeout, 'exit', style);
    const ease = (typeof easing === 'object' ? easing.exit : easing) || MODAL_FLY_EASE_EXIT;
    node.style.transition = [
      `transform ${ms}ms ${ease}`,
      `opacity ${modalFlyOpacityDurationMs(ms)}ms ease`,
    ].join(', ');
    onExit?.(node);
  });

  const handleExited = withExitNode((node) => {
    node.style.transition = '';
    lockedAnchorRef.current = null;
    onExited?.(node);
  });

  const handleAddEndListener = (next: () => void) => {
    if (addEndListener && nodeRef.current) {
      addEndListener(nodeRef.current, next);
    }
  };

  return (
    <Transition
      appear={appear}
      in={inProp}
      nodeRef={nodeRef}
      onEnter={handleEnter}
      onEntered={withEnterNode(onEntered)}
      onEntering={withEnterNode(onEntering)}
      onExit={handleExit}
      onExited={handleExited}
      onExiting={withExitNode(onExiting)}
      addEndListener={addEndListener ? handleAddEndListener : undefined}
      timeout={timeout}
      {...other}
    >
      {(state, childProps) => {
        const child = children as React.ReactElement<{
          style?: React.CSSProperties;
          ref?: React.Ref<unknown>;
        }>;
        const { ownerState: _ownerState, ...restChildProps } = childProps as {
          ownerState?: unknown;
        } & Record<string, unknown>;
        const base =
          state === 'exited' && !inProp
            ? hiddenStyles
            : styles[state] || styles.exited;

        // На exit после handleExit якорь мог обновиться — для exiting берём актуальный from.
        const liveFrom = lockedAnchorRef.current?.fromTransform ?? fromTransform;
        const liveOrigin = lockedAnchorRef.current?.transformOrigin ?? transformOrigin;
        const resolvedBase =
          state === 'exiting' || state === 'exited'
            ? { ...base, transform: liveFrom }
            : base;

        return React.cloneElement(child, {
          style: {
            ...child.props.style,
            ...style,
            transformOrigin: liveOrigin,
            willChange: 'transform, opacity',
            ...resolvedBase,
          },
          ref: handleRef,
          ...restChildProps,
        });
      }}
    </Transition>
  );
});

export default DialogFlyToBottomLeftTransition;

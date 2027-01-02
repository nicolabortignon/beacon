// The full-screen image viewer (the design's "media lightbox" gap component, for mobile): the `full`
// variant of each image on black (`large` for chat's memory-only images, lib/media/imageCache.ts),
// swiping between them, with Previous and Next buttons as the single-pointer way to do the same
// (WCAG 2.5.7). "Image 2 of 5" is announced as the person moves.
// Animated GIFs play here only, start paused with Reduce Motion, and can always be paused.
//
// Zoom: on iOS each page is a native zooming scroll view, so pinching and double-tapping zoom in and
// out. react-native-gesture-handler and Reanimated aren't dependencies of the app (they're only
// installed for expo-router's drawer, at versions SDK 58 doesn't list), so Android has no zoom yet.

import type { Attachment } from '@beacon/core';
import { MIN_TOUCH_TARGET, Text, useTheme } from '@beacon/ui-native';
import { Image } from 'expo-image';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  AccessibilityInfo,
  FlatList,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { imageLabel } from '@/lib/media/grid';
import { imageCachePolicy, viewerImagePath, viewerPlaceholder } from '@/lib/media/imageCache';
import { clampIndex, isDoubleTap, MAX_ZOOM, positionLabel, zoomRectAt, type Tap } from '@/lib/media/viewer';
import { useMediaSource, useReduceMotion } from './hooks';
import { MediaIcon, type MediaIconName } from './MediaIcon';

export interface MediaViewerProps {
  images: readonly Attachment[];
  /** The image it opens on. */
  initialIndex: number;
  /** Chat images: kept in memory only, never on disk (lib/media/imageCache.ts). */
  memoryOnly?: boolean;
  onClose: () => void;
}

/** Light content on black, whatever the app's colour scheme. */
const ON_BLACK = 'rgb(255, 255, 255)';
const SCRIM = 'rgba(0, 0, 0, 0.55)';

export function MediaViewer({ images, initialIndex, memoryOnly = false, onClose }: MediaViewerProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const reduceMotion = useReduceMotion();
  const count = images.length;
  const [index, setIndex] = useState(() => clampIndex(initialIndex, count));
  const [zoomed, setZoomed] = useState(false);
  const [playing, setPlaying] = useState(true);
  const pager = useRef<FlatList<Attachment>>(null);

  // GIFs wait for Play when the person has asked for less motion.
  useEffect(() => {
    setPlaying(!reduceMotion);
  }, [reduceMotion]);

  const current = images[index];
  useEffect(() => {
    if (count > 1) AccessibilityInfo.announceForAccessibilityWithOptions(positionLabel(index, count), { queue: true });
  }, [index, count]);

  // Turning an iPad changes every page's width: stay on the same image.
  const laidOutWidth = useRef(width);
  useEffect(() => {
    if (laidOutWidth.current === width) return;
    laidOutWidth.current = width;
    pager.current?.scrollToIndex({ index, animated: false });
  }, [width, index]);

  const goTo = useCallback(
    (next: number) => {
      const target = clampIndex(next, count);
      pager.current?.scrollToIndex({ index: target, animated: !reduceMotion });
      setIndex(target);
      setZoomed(false);
    },
    [count, reduceMotion],
  );

  const onSettled = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const next = clampIndex(event.nativeEvent.contentOffset.x / width, count);
    if (next !== index) {
      setIndex(next);
      setZoomed(false);
    }
  };

  const controlStyle = ({ pressed }: { pressed: boolean }) => ({
    width: MIN_TOUCH_TARGET,
    height: MIN_TOUCH_TARGET,
    borderRadius: MIN_TOUCH_TARGET / 2,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    backgroundColor: pressed ? 'rgba(255, 255, 255, 0.25)' : SCRIM,
  });

  const control = (icon: MediaIconName, label: string, onPress: () => void, disabled = false) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={theme.spacing[100]}
      style={(state) => [controlStyle(state), { opacity: disabled ? 0.4 : 1 }]}
    >
      <MediaIcon name={icon} color={ON_BLACK} size={22} />
    </Pressable>
  );

  const description = current === undefined ? '' : current.altText.trim();

  return (
    <Modal
      visible
      animationType={reduceMotion ? 'none' : 'fade'}
      presentationStyle="overFullScreen"
      transparent
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape']}
      onRequestClose={onClose}
    >
      <StatusBar style="light" />
      {/* VoiceOver's escape gesture (two-finger Z) closes it, like the Close button. */}
      <View style={{ flex: 1, backgroundColor: theme.colors.staticBlack }} accessibilityViewIsModal onAccessibilityEscape={onClose}>
        <FlatList
          ref={pager}
          data={images}
          horizontal
          pagingEnabled
          scrollEnabled={!zoomed && count > 1}
          showsHorizontalScrollIndicator={false}
          keyExtractor={(image) => image.id}
          initialScrollIndex={index}
          getItemLayout={(_data, itemIndex) => ({ length: width, offset: width * itemIndex, index: itemIndex })}
          onMomentumScrollEnd={onSettled}
          // Only the image on screen and its neighbours are kept.
          windowSize={3}
          initialNumToRender={1}
          maxToRenderPerBatch={1}
          extraData={`${index}:${playing}:${width}:${height}`}
          renderItem={({ item, index: itemIndex }) => (
            <ViewerPage
              image={item}
              label={imageLabel(item, itemIndex, count)}
              width={width}
              height={height}
              active={itemIndex === index}
              playing={playing}
              memoryOnly={memoryOnly}
              onZoomChange={itemIndex === index ? setZoomed : undefined}
            />
          )}
        />
        <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { paddingTop: insets.top + theme.spacing[100], paddingBottom: insets.bottom + theme.spacing[200] }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: theme.spacing[200] }}>
            {control('close', 'Close', onClose)}
            {count > 1 ? (
              // Said with each move, so it's not read again here.
              <View style={{ paddingHorizontal: theme.spacing[200], paddingVertical: theme.spacing[75], borderRadius: 999, backgroundColor: SCRIM }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                <Text variant="metaStrong" style={{ color: ON_BLACK }}>
                  {`${index + 1} of ${count}`}
                </Text>
              </View>
            ) : (
              <View />
            )}
            {current?.animated === true ? control(playing ? 'pause' : 'play', playing ? 'Pause animation' : 'Play animation', () => setPlaying((value) => !value)) : <View style={{ width: MIN_TOUCH_TARGET }} />}
          </View>
          <View style={{ flex: 1 }} pointerEvents="none" />
          {description !== '' || count > 1 ? (
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: theme.spacing[200], paddingHorizontal: theme.spacing[200] }}>
              {count > 1 ? control('chevronLeft', 'Previous image', () => goTo(index - 1), index === 0) : null}
              <View style={{ flex: 1 }}>
                {description !== '' ? (
                  // The image itself reads its description; this copy is for sighted people.
                  <View style={{ padding: theme.spacing[200], borderRadius: theme.cornerRadius.medium, backgroundColor: SCRIM }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
                    <Text variant="bodySm" numberOfLines={4} style={{ color: ON_BLACK }}>
                      {description}
                    </Text>
                  </View>
                ) : null}
              </View>
              {count > 1 ? control('chevronRight', 'Next image', () => goTo(index + 1), index === count - 1) : null}
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

interface ViewerPageProps {
  image: Attachment;
  label: string;
  width: number;
  height: number;
  /** The page on screen: only it animates, and it resets its zoom when it leaves. */
  active: boolean;
  playing: boolean;
  memoryOnly: boolean;
  onZoomChange?: (zoomed: boolean) => void;
}

function ViewerPage({ image, label, width, height, active, playing, memoryOnly, onZoomChange }: ViewerPageProps) {
  // A post image's `full`; a chat image's `large`, so no 4,096 px decode stays in the memory-only cache.
  const shown = useMediaSource(viewerImagePath(image, memoryOnly));
  // The `large` variant is usually cached from the post already: it stands in while `full` loads
  // (not for chat images, whose placeholder would be kept on disk).
  const large = useMediaSource(memoryOnly ? null : image.urls.large);
  const zoomer = useRef<ComponentRef<typeof ScrollView>>(null);
  const lastTap = useRef<Tap | null>(null);
  const zoomed = useRef(false);

  // Leaving a page zooms it back out.
  useEffect(() => {
    if (!active && zoomed.current) {
      zoomer.current?.scrollResponderZoomTo({ x: 0, y: 0, width, height, animated: false });
      zoomed.current = false;
    }
  }, [active, width, height]);

  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const isZoomed = (event.nativeEvent.zoomScale ?? 1) > 1.01;
    if (isZoomed !== zoomed.current) {
      zoomed.current = isZoomed;
      onZoomChange?.(isZoomed);
    }
  };

  const onTap = (x: number, y: number) => {
    const tap = { time: Date.now(), x, y };
    if (!isDoubleTap(lastTap.current, tap)) {
      lastTap.current = tap;
      return;
    }
    lastTap.current = null;
    const rect = zoomed.current ? { x: 0, y: 0, width, height } : zoomRectAt(x, y, width, height);
    zoomer.current?.scrollResponderZoomTo({ ...rect, animated: true });
  };

  const picture =
    shown === null ? null : (
      <Image
        source={shown}
        placeholder={viewerPlaceholder(large, image.placeholder, memoryOnly)}
        placeholderContentFit="contain"
        contentFit="contain"
        cachePolicy={imageCachePolicy(memoryOnly)}
        autoplay={active && playing}
        // Zooming on iOS scales the view, so the page on screen keeps every pixel to stay sharp.
        allowDownscaling={Platform.OS !== 'ios' || !active}
        recyclingKey={image.id}
        accessible
        accessibilityLabel={label}
        accessibilityRole="image"
        style={{ width, height }}
      />
    );

  if (Platform.OS !== 'ios') return <View style={{ width, height, justifyContent: 'center' }}>{picture}</View>;

  return (
    <ScrollView
      ref={zoomer}
      style={{ width, height }}
      contentContainerStyle={{ width, height }}
      maximumZoomScale={MAX_ZOOM}
      minimumZoomScale={1}
      bouncesZoom
      centerContent
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      scrollEventThrottle={32}
      onScroll={onScroll}
    >
      <Pressable accessible={false} onPress={(event) => onTap(event.nativeEvent.locationX, event.nativeEvent.locationY)}>
        {picture}
      </Pressable>
    </ScrollView>
  );
}

export type MomentsWidgetMoment = {
  id: string;
  thumbnailUri: string;
  posterName: string;
  caption: string;
  capturedLabel: string;
};

export type MomentsWidgetProps = {
  moments: MomentsWidgetMoment[];
  deepLink: string;
};

export const MOMENTS_WIDGET_DEEP_LINK = 'mobile://notes?showMoments=1';

export const EMPTY_MOMENTS_WIDGET: MomentsWidgetProps = {
  moments: [],
  deepLink: MOMENTS_WIDGET_DEEP_LINK,
};

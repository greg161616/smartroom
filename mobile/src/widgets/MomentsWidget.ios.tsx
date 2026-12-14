import {HStack, Image, Spacer, Text, VStack, ZStack} from '@expo/ui/swift-ui';
import {aspectRatio, background, clipShape, containerBackground, containerRelativeFrame, font, foregroundColor, padding, resizable, shapes, widgetURL} from '@expo/ui/swift-ui/modifiers';
import {PlatformColor} from 'react-native';
import {createWidget} from 'expo-widgets';
import type {MomentsWidgetProps} from './momentsWidgetTypes';
import {EMPTY_MOMENTS_WIDGET} from './momentsWidgetTypes';

const MomentsWidgetLayout = (props: MomentsWidgetProps) => {
  'widget';
  const moment = props.moments[0];
  return (
    <ZStack
      modifiers={[
        containerBackground(PlatformColor('black'), 'widget'),
        containerRelativeFrame({axes: 'both'}),
        clipShape('roundedRectangle', 22),
        widgetURL(props.deepLink),
      ]}
    >
      {moment ? (
        <Image
          uiImage={moment.thumbnailUri}
          modifiers={[
            resizable(),
            aspectRatio({contentMode: 'fit'}),
            containerRelativeFrame({axes: 'both'}),
          ]}
        />
      ) : null}
      {moment?.posterName ? (
        <VStack
          alignment="leading"
          spacing={0}
          modifiers={[containerRelativeFrame({axes: 'both'}), padding({all: 12})]}
        >
          <HStack>
            <Text
              modifiers={[
                font({weight: 'bold', size: 12}),
                foregroundColor('#FFFFFF'),
                padding({horizontal: 9, vertical: 6}),
                background('#000000AA', shapes.capsule()),
              ]}
            >
              {moment.posterName}
            </Text>
            <Spacer />
          </HStack>
          <Spacer />
        </VStack>
      ) : null}
    </ZStack>
  );
};

export default createWidget<MomentsWidgetProps>(
  'MomentsWidget',
  MomentsWidgetLayout,
  EMPTY_MOMENTS_WIDGET,
);
